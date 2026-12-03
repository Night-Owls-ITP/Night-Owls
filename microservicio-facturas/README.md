# Microservicio de PDF de facturas

Este proceso Node.js no usa MySQL. Recibe por HTTP los datos preparados por el
backend NestJS, genera el PDF en memoria y registra únicamente el ID de la
factura procesada.

## Demo local (Windows PowerShell)

Requiere Node.js y que MySQL/backend estén configurados como en la aplicación.
Usa dos terminales, ambas ubicadas en la raíz del repositorio.

**Terminal 1 — microservicio:**

```powershell
cd .\microservicio-facturas
npm install
npm start
```

Escucha en `http://localhost:3001` por defecto. Se puede cambiar el puerto con
`$env:PORT = "3002"` antes de `npm start`.

**Terminal 2 — backend NestJS:**

```powershell
cd .\backend
npm install
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

Completa en `.env` las credenciales locales de MySQL y `JWT_SECRET`. Conserva:

```dotenv
PORT=3000
FACTURAS_PDF_SERVICE_URL=http://localhost:3001
```

Arranca el backend:

```powershell
npm run start:dev
```

### Descargar una factura en Postman

1. Inicia sesión con `POST http://localhost:3000/auth/login`, usando las
   credenciales locales de un usuario activo con rol `administrador` o
   `cajero`. Envía `Content-Type: application/json` y el JSON:

   ```json
   { "email": "EMAIL_LOCAL", "password": "CONTRASENA_LOCAL" }
   ```

2. Copia `access_token` directamente desde la respuesta, sin compartirlo ni
   guardarlo en logs. En Postman elige **Bearer Token** y pega el JWT.
3. Consulta `GET http://localhost:3000/facturas` y usa el `id` de una factura
   existente.
4. Solicita `GET http://localhost:3000/facturas/ID/pdf`. En Postman selecciona
   **Send and Download** para guardar la respuesta `factura-ID.pdf`.
5. La Terminal 1 mostrará `PDF generado para factura ID` después de la llamada.
   No se registran nombres, datos de contacto ni tokens.

### Demostrar la dependencia

Detén el proceso de la Terminal 1 con `Ctrl+C` y repite la petición PDF con un
ID de factura existente. El backend debe responder `503 Service Unavailable`;
al volver a iniciar el microservicio, la descarga vuelve a funcionar.

La generación del documento está separada para aislar una tarea de formato y
uso de memoria del proceso de negocio/API. El servicio PDF puede escalarse o
desplegarse independientemente y no necesita credenciales ni conexión a MySQL;
NestJS conserva la autenticación, los permisos y la consulta de datos.
