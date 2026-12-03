import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Server } from 'node:http';
import request from 'supertest';
import { FacturasController } from './facturas.controller';
import { FacturasService } from './facturas.service';

jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
}));
jest.mock('@nestjs/typeorm', () => ({
  InjectDataSource: () => () => undefined,
  InjectRepository: () => () => undefined,
}));

describe('FacturasController PDF endpoint', () => {
  let app: INestApplication;
  const pdf = Buffer.from('%PDF-1.4\n%%EOF', 'ascii');
  const facturasService = {
    generarPdf: jest.fn(),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [FacturasController],
      providers: [{ provide: FacturasService, useValue: facturasService }],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    facturasService.generarPdf.mockResolvedValue(pdf);
  });

  it('returns a downloadable PDF using the invoice ID in its filename', async () => {
    const response = await request(app.getHttpServer() as Server)
      .get('/facturas/123/pdf')
      .expect(200)
      .expect('Content-Type', /application\/pdf/)
      .expect('Content-Disposition', 'attachment; filename="factura-123.pdf"');

    expect(Buffer.isBuffer(response.body)).toBe(true);
    expect(response.body).toEqual(pdf);
    expect(facturasService.generarPdf).toHaveBeenCalledWith(123);
  });
});
