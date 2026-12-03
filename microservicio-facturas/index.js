const http = require('node:http');
const PDFDocument = require('pdfkit');

const port = Number(process.env.PORT || 3001);
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_PDF_BYTES = 10 * 1024 * 1024;
const AMOUNT_PATTERN = /^(?:0|[1-9]\d{0,7})(?:\.\d{1,2})?$/;

function sendJson(response, statusCode, data) {
  response.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

function isDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function isAmount(value) {
  return typeof value === 'string' && AMOUNT_PATTERN.test(value);
}

function validateInvoice(invoice) {
  if (!invoice || typeof invoice !== 'object' || Array.isArray(invoice)) {
    return 'El cuerpo debe ser un objeto de factura';
  }
  if (!Number.isSafeInteger(invoice.id) || invoice.id <= 0) {
    return 'id debe ser un entero positivo';
  }
  if (typeof invoice.numero !== 'string' || invoice.numero.length < 1 || invoice.numero.length > 50) {
    return 'numero debe tener entre 1 y 50 caracteres';
  }
  if (!isDate(invoice.fecha)) {
    return 'fecha debe ser una fecha válida con formato AAAA-MM-DD';
  }
  if (!Number.isSafeInteger(invoice.ordenTrabajoId) || invoice.ordenTrabajoId <= 0) {
    return 'ordenTrabajoId debe ser un entero positivo';
  }
  if (!isAmount(invoice.total)) {
    return 'total debe ser un monto no negativo con hasta dos decimales';
  }
  if (!Array.isArray(invoice.conceptos) || invoice.conceptos.length > 500) {
    return 'conceptos debe ser una lista de hasta 500 elementos';
  }
  for (const concepto of invoice.conceptos) {
    if (!concepto || typeof concepto !== 'object' || Array.isArray(concepto)) {
      return 'cada concepto debe ser un objeto';
    }
    if (
      typeof concepto.tipo !== 'string' ||
      concepto.tipo.length < 1 ||
      concepto.tipo.length > 30
    ) {
      return 'cada concepto debe incluir un tipo válido';
    }
    if (
      typeof concepto.descripcion !== 'string' ||
      concepto.descripcion.trim().length < 1 ||
      concepto.descripcion.length > 500
    ) {
      return 'cada concepto debe incluir una descripción válida';
    }
    if (
      !Number.isSafeInteger(concepto.cantidad) ||
      concepto.cantidad < 1 ||
      concepto.cantidad > 1000000
    ) {
      return 'la cantidad de cada concepto debe ser un entero positivo';
    }
    if (!isAmount(concepto.precioUnitario) || !isAmount(concepto.subtotal)) {
      return 'cada concepto debe incluir montos válidos';
    }
  }
  return null;
}

async function readJson(request) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > MAX_BODY_BYTES) {
      const error = new Error('El cuerpo excede el tamaño permitido');
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    const error = new Error('El cuerpo debe contener JSON válido');
    error.statusCode = 400;
    throw error;
  }
}

function generarPdf(factura) {
  return new Promise((resolve, reject) => {
    const document = new PDFDocument({ size: 'A4', margin: 48 });
    const chunks = [];
    document.on('data', (chunk) => chunks.push(chunk));
    document.on('end', () => resolve(Buffer.concat(chunks)));
    document.on('error', reject);

    document.fontSize(20).text('Factura del taller', { align: 'center' });
    document.moveDown();
    document.fontSize(11);
    document.text(`Factura: ${factura.numero} (ID ${factura.id})`);
    document.text(`Fecha: ${factura.fecha}`);
    document.text(`Orden de trabajo: ${factura.ordenTrabajoId}`);
    document.moveDown();
    document.fontSize(13).text('Conceptos', { underline: true });
    document.moveDown(0.5);

    if (factura.conceptos.length === 0) {
      document.fontSize(10).text('Sin conceptos registrados.');
    } else {
      for (const concepto of factura.conceptos) {
        document
          .fontSize(10)
          .text(`${concepto.tipo}: ${concepto.descripcion}`)
          .text(
            `Cantidad: ${concepto.cantidad} | Unitario: $ ${concepto.precioUnitario} | Subtotal: $ ${concepto.subtotal}`,
            { indent: 12 },
          )
          .moveDown(0.4);
      }
    }

    document.moveDown();
    document
      .fontSize(13)
      .text(`TOTAL: $ ${factura.total}`, { align: 'right' });
    document.end();
  });
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);

  if (request.method === 'GET' && url.pathname === '/health') {
    sendJson(response, 200, { status: 'ok' });
    return;
  }

  if (request.method !== 'POST' || url.pathname !== '/facturas/pdf') {
    sendJson(response, 404, { error: 'Ruta no encontrada' });
    return;
  }

  try {
    const factura = await readJson(request);
    const validationError = validateInvoice(factura);
    if (validationError) {
      sendJson(response, 400, { error: validationError });
      return;
    }

    const pdf = await generarPdf(factura);
    if (pdf.length > MAX_PDF_BYTES) {
      sendJson(response, 500, { error: 'El PDF generado excede el tamaño permitido' });
      return;
    }

    response.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Length': pdf.length,
    });
    response.end(pdf);
    console.info(`[facturas-pdf] PDF generado para factura ${factura.id}`);
  } catch (error) {
    const statusCode = Number.isInteger(error.statusCode) ? error.statusCode : 500;
    sendJson(
      response,
      statusCode,
      { error: statusCode === 500 ? 'No se pudo generar el PDF' : error.message },
    );
    if (statusCode === 500) {
      console.error('[facturas-pdf] Error al generar PDF');
    }
  }
});

server.listen(port, () => {
  console.info(`[facturas-pdf] Servicio disponible en el puerto ${port}`);
});
