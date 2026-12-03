import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  BadGatewayException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { DetalleRepuesto } from '../detalles-repuesto/detalle-repuesto.entity';
import { DetalleServicio } from '../detalles-servicio/detalle-servicio.entity';
import { OrdenTrabajo } from '../ordenes-trabajo/orden-trabajo.entity';
import { Pago } from '../pagos/pago.entity';
import {
  calcularSubtotal,
  precioACentavos,
  centavosAPrecio,
} from '../common/money';
import { CreateFacturaDto } from './dto/create-factura.dto';
import { UpdateFacturaDto } from './dto/update-factura.dto';
import { Factura } from './factura.entity';

@Injectable()
export class FacturasService {
  private readonly pdfServiceUrl: string;
  private readonly pdfServiceTimeoutMs = 5000;

  constructor(
    @InjectRepository(Factura)
    private readonly facturaRepository: Repository<Factura>,
    @InjectRepository(OrdenTrabajo)
    private readonly ordenRepository: Repository<OrdenTrabajo>,
    @InjectRepository(DetalleServicio)
    private readonly detalleServicioRepository: Repository<DetalleServicio>,
    @InjectRepository(DetalleRepuesto)
    private readonly detalleRepuestoRepository: Repository<DetalleRepuesto>,
    @InjectDataSource()
    private readonly dataSource: DataSource,
    configService: ConfigService,
  ) {
    this.pdfServiceUrl = configService.get<string>(
      'FACTURAS_PDF_SERVICE_URL',
      'http://localhost:3001',
    );
  }

  async crear(datos: CreateFacturaDto): Promise<Factura> {
    return this.dataSource.transaction(async (manager) => {
      const orden = await manager.getRepository(OrdenTrabajo).findOne({
        where: { id: Number(datos.ordenTrabajoId) },
        lock: { mode: 'pessimistic_write' },
      });
      if (!orden) {
        throw new NotFoundException(
          `Orden de trabajo con ID ${datos.ordenTrabajoId} no encontrada`,
        );
      }
      const facturaExistente = await manager.getRepository(Factura).findOne({
        where: { ordenTrabajo: { id: orden.id } },
        lock: { mode: 'pessimistic_write' },
      });
      if (facturaExistente) {
        throw new ConflictException(
          'La orden ya tiene una factura emitida',
        );
      }

      const total = await this.calcularTotal(manager, orden.id);
      const factura = manager.getRepository(Factura).create({
        numero: datos.numero,
        fecha: datos.fecha,
        ordenTrabajo: orden,
        total: total,
      });
      return manager.getRepository(Factura).save(factura);
    });
  }

  async obtenerTodos(): Promise<Factura[]> {
    return this.facturaRepository.find({ relations: { ordenTrabajo: true } });
  }

  async obtenerPorId(id: number): Promise<Factura> {
    this.validarId(id);
    const factura = await this.facturaRepository.findOne({
      where: { id },
      relations: { ordenTrabajo: true },
    });
    if (!factura) {
      throw new NotFoundException(`Factura con ID ${id} no encontrada`);
    }
    return factura;
  }

  async generarPdf(id: number): Promise<Buffer> {
    const factura = await this.obtenerPorId(id);
    const ordenTrabajoId = factura.ordenTrabajoId ?? factura.ordenTrabajo.id;
    const [servicios, repuestos] = await Promise.all([
      this.detalleServicioRepository.find({
        where: { ordenTrabajo: { id: ordenTrabajoId } },
        relations: { servicio: true },
      }),
      this.detalleRepuestoRepository.find({
        where: { ordenTrabajo: { id: ordenTrabajoId } },
        relations: { repuesto: true },
      }),
    ]);

    const datos = {
      id: factura.id,
      numero: factura.numero,
      fecha: factura.fecha,
      ordenTrabajoId,
      total: factura.total,
      conceptos: [
        ...servicios.map((detalle) => ({
          tipo: 'Servicio',
          descripcion: detalle.servicio.nombre,
          cantidad: detalle.cantidad,
          precioUnitario: detalle.precioUnitario,
          subtotal: calcularSubtotal(detalle.precioUnitario, detalle.cantidad),
        })),
        ...repuestos.map((detalle) => ({
          tipo: 'Repuesto',
          descripcion: detalle.repuesto.nombre,
          cantidad: detalle.cantidad,
          precioUnitario: detalle.precioUnitario,
          subtotal: calcularSubtotal(detalle.precioUnitario, detalle.cantidad),
        })),
      ],
    };

    const abortController = new AbortController();
    const timeout = setTimeout(
      () => abortController.abort(),
      this.pdfServiceTimeoutMs,
    );
    let response: globalThis.Response;

    try {
      response = await fetch(new URL('/facturas/pdf', this.pdfServiceUrl), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(datos),
        signal: abortController.signal,
      });
    } catch {
      clearTimeout(timeout);
      throw new ServiceUnavailableException(
        'El servicio de generación de facturas no está disponible',
      );
    }

    if (!response.ok) {
      clearTimeout(timeout);
      throw new BadGatewayException(
        'El servicio de generación de facturas devolvió un error',
      );
    }

    const contentType = response.headers.get('content-type');
    if (!contentType?.toLowerCase().startsWith('application/pdf')) {
      clearTimeout(timeout);
      throw new BadGatewayException(
        'El servicio de generación de facturas devolvió un tipo de contenido inválido',
      );
    }

    let pdf: Buffer;
    try {
      pdf = Buffer.from(await response.arrayBuffer());
    } catch {
      if (abortController.signal.aborted) {
        throw new ServiceUnavailableException(
          'El servicio de generación de facturas excedió el tiempo de espera',
        );
      }
      throw new BadGatewayException(
        'No se pudo leer el PDF devuelto por el servicio de facturas',
      );
    } finally {
      clearTimeout(timeout);
    }

    const pdfHeader = pdf.subarray(0, 5).toString('ascii');
    const pdfEnd = pdf
      .subarray(Math.max(0, pdf.length - 1024))
      .toString('ascii');
    if (
      pdf.length === 0 ||
      pdf.length > 10 * 1024 * 1024 ||
      pdfHeader !== '%PDF-' ||
      !pdfEnd.includes('%%EOF')
    ) {
      throw new BadGatewayException(
        'El servicio de generación de facturas devolvió un PDF inválido',
      );
    }

    return pdf;
  }

  async actualizar(id: number, datos: UpdateFacturaDto): Promise<Factura> {
    const factura = await this.obtenerPorId(id);
    if (datos.ordenTrabajoId !== undefined) {
      throw new BadRequestException('No se puede cambiar la orden asociada a la factura');
    }

    const cambios: Partial<Factura> = {};

    if (datos.numero !== undefined) {
      cambios.numero = datos.numero;
    }
    if (datos.fecha !== undefined) {
      cambios.fecha = datos.fecha;
    }
    if (Object.keys(cambios).length === 0) {
      return factura;
    }

    if (datos.numero !== undefined && datos.numero !== factura.numero) {
      const duplicada = await this.facturaRepository.findOne({
        where: { numero: datos.numero },
      });
      if (duplicada && duplicada.id !== id) {
        throw new ConflictException('El número de factura ya existe');
      }
    }

    await this.facturaRepository.update(id, cambios);
    return this.obtenerPorId(id);
  }

  async eliminar(id: number): Promise<{ message: string }> {
    this.validarId(id);
    return this.dataSource.transaction(async (manager) => {
      const factura = await manager.getRepository(Factura).findOne({
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!factura) {
        throw new NotFoundException(`Factura con ID ${id} no encontrada`);
      }
      const pagos = await manager.getRepository(Pago).count({
        where: { factura: { id: factura.id } },
      });
      if (pagos > 0) {
        throw new ConflictException(
          'No se puede eliminar una factura con pagos asociados',
        );
      }
      await manager.getRepository(Factura).remove(factura);
      return { message: 'Factura eliminada correctamente' };
    });
  }

  private async calcularTotal(
    manager: DataSource | any,
    ordenTrabajoId: number,
  ): Promise<string> {
    const servicios = await manager.getRepository(DetalleServicio).find({
      where: { ordenTrabajo: { id: ordenTrabajoId } },
    });
    const repuestos = await manager.getRepository(DetalleRepuesto).find({
      where: { ordenTrabajo: { id: ordenTrabajoId } },
    });

    let totalCentavos = 0n;

    for (const detalle of servicios) {
      totalCentavos += precioACentavos(detalle.precioUnitario) * BigInt(detalle.cantidad);
    }

    for (const detalle of repuestos) {
      totalCentavos += precioACentavos(detalle.precioUnitario) * BigInt(detalle.cantidad);
    }

    return centavosAPrecio(totalCentavos);
  }

  private validarId(id: number): void {
    if (!Number.isInteger(id) || id <= 0) {
      throw new NotFoundException(`Factura con ID ${id} no encontrada`);
    }
  }
}
