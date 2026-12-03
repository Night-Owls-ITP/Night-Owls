import {
  BadGatewayException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, Repository } from 'typeorm';
import { DetalleRepuesto } from '../detalles-repuesto/detalle-repuesto.entity';
import { DetalleServicio } from '../detalles-servicio/detalle-servicio.entity';
import { OrdenTrabajo } from '../ordenes-trabajo/orden-trabajo.entity';
import { Factura } from './factura.entity';
import { FacturasService } from './facturas.service';

jest.mock('@nestjs/typeorm', () => ({
  InjectDataSource: () => () => undefined,
  InjectRepository: () => () => undefined,
}));
jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
}));

describe('FacturasService PDF', () => {
  const facturaRepository = {
    findOne: jest.fn(),
  } as unknown as Repository<Factura>;
  const ordenRepository = {} as Repository<OrdenTrabajo>;
  const detalleServicioRepository = {
    find: jest.fn(),
  } as unknown as Repository<DetalleServicio>;
  const detalleRepuestoRepository = {
    find: jest.fn(),
  } as unknown as Repository<DetalleRepuesto>;
  const service = new FacturasService(
    facturaRepository,
    ordenRepository,
    detalleServicioRepository,
    detalleRepuestoRepository,
    {} as DataSource,
    {
      get: jest.fn().mockReturnValue('http://localhost:3001'),
    } as unknown as ConfigService,
  );

  const factura = {
    id: 123,
    numero: 'FAC-123',
    fecha: '2026-10-21',
    total: '28.25',
    ordenTrabajoId: 7,
    ordenTrabajo: { id: 7 },
  } as Factura;

  beforeEach(() => {
    jest.clearAllMocks();
    (facturaRepository.findOne as jest.Mock).mockResolvedValue(factura);
    (detalleServicioRepository.find as jest.Mock).mockResolvedValue([
      {
        cantidad: 2,
        precioUnitario: '10.00',
        servicio: { nombre: 'Diagnóstico' },
      },
    ]);
    (detalleRepuestoRepository.find as jest.Mock).mockResolvedValue([
      {
        cantidad: 1,
        precioUnitario: '8.25',
        repuesto: { nombre: 'Filtro' },
      },
    ]);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('envía los datos de factura y conceptos al servicio y devuelve su PDF', async () => {
    const pdf = Buffer.from('%PDF-1.4\ncontenido\n%%EOF', 'ascii');
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(pdf, {
        headers: { 'Content-Type': 'application/pdf' },
      }),
    );

    await expect(service.generarPdf(123)).resolves.toEqual(pdf);

    const [requestUrl, request] = fetchMock.mock.calls[0];
    expect(requestUrl).toBeInstanceOf(URL);
    if (!(requestUrl instanceof URL)) {
      throw new Error('Expected the PDF service URL to be a URL instance');
    }
    expect(requestUrl.href).toBe('http://localhost:3001/facturas/pdf');
    if (typeof request?.body !== 'string') {
      throw new Error('Expected JSON request body');
    }
    expect(JSON.parse(request.body)).toEqual({
      id: 123,
      numero: 'FAC-123',
      fecha: '2026-10-21',
      ordenTrabajoId: 7,
      total: '28.25',
      conceptos: [
        {
          tipo: 'Servicio',
          descripcion: 'Diagnóstico',
          cantidad: 2,
          precioUnitario: '10.00',
          subtotal: '20.00',
        },
        {
          tipo: 'Repuesto',
          descripcion: 'Filtro',
          cantidad: 1,
          precioUnitario: '8.25',
          subtotal: '8.25',
        },
      ],
    });
  });

  it('returns 404 without calling the PDF service for an unknown invoice', async () => {
    (facturaRepository.findOne as jest.Mock).mockResolvedValue(null);
    const fetchMock = jest.spyOn(globalThis, 'fetch');

    await expect(service.generarPdf(999)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('maps an unavailable PDF service to 503', async () => {
    jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));

    await expect(service.generarPdf(123)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('aborts a request that exceeds the PDF service timeout with 503', async () => {
    jest.useFakeTimers();
    jest.spyOn(globalThis, 'fetch').mockImplementation(
      (_input, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener(
            'abort',
            () => reject(new Error('aborted')),
            { once: true },
          );
        }),
    );

    const pdfPromise = service.generarPdf(123);
    const pdfRejection = expect(pdfPromise).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    await jest.advanceTimersByTimeAsync(5000);
    await pdfRejection;
  });

  it('maps an error response or invalid PDF response to 502', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('failure', { status: 500 }));
    await expect(service.generarPdf(123)).rejects.toBeInstanceOf(
      BadGatewayException,
    );

    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('not a pdf', {
        headers: { 'Content-Type': 'application/pdf' },
      }),
    );
    await expect(service.generarPdf(123)).rejects.toBeInstanceOf(
      BadGatewayException,
    );
  });
});
