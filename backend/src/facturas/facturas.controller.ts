import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { Roles } from '../auth/roles.decorator';
import { CreateFacturaDto } from './dto/create-factura.dto';
import { UpdateFacturaDto } from './dto/update-factura.dto';
import { FacturasService } from './facturas.service';
import { UserRole } from '../usuarios/user-role.enum';

@Controller('facturas')
export class FacturasController {
  constructor(private readonly facturasService: FacturasService) {}

  @Post()
  @Roles(UserRole.ADMINISTRADOR, UserRole.CAJERO)
  crear(@Body() createFacturaDto: CreateFacturaDto) {
    return this.facturasService.crear(createFacturaDto);
  }

  @Get()
  @Roles(UserRole.ADMINISTRADOR, UserRole.CAJERO)
  obtenerTodos() {
    return this.facturasService.obtenerTodos();
  }

  @Get(':id/pdf')
  @Roles(UserRole.ADMINISTRADOR, UserRole.CAJERO)
  async descargarPdf(
    @Param('id', ParseIntPipe) id: number,
    @Res() response: Response,
  ): Promise<void> {
    const pdf = await this.facturasService.generarPdf(id);
    response.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="factura-${id}.pdf"`,
    });
    response.send(pdf);
  }

  @Get(':id')
  @Roles(UserRole.ADMINISTRADOR, UserRole.CAJERO)
  obtenerPorId(@Param('id', ParseIntPipe) id: number) {
    return this.facturasService.obtenerPorId(id);
  }

  @Patch(':id')
  @Roles(UserRole.ADMINISTRADOR, UserRole.CAJERO)
  actualizar(
    @Param('id', ParseIntPipe) id: number,
    @Body() updateFacturaDto: UpdateFacturaDto,
  ) {
    return this.facturasService.actualizar(id, updateFacturaDto);
  }

  @Delete(':id')
  @Roles(UserRole.ADMINISTRADOR, UserRole.CAJERO)
  eliminar(@Param('id', ParseIntPipe) id: number) {
    return this.facturasService.eliminar(id);
  }
}
