// src/main.ts
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../stock-app/backend/src/app.module';
import { NestExpressApplication } from '@nestjs/platform-express';
import * as fs from 'fs';
import * as dotenv from 'dotenv';
import { ConfigService } from '@nestjs/config';
import { json, urlencoded } from 'express'; // Import 'json' and 'urlencoded' from 'express'

async function bootstrap() {
  dotenv.config();

  const configService = new ConfigService(); // Instancia ConfigService para acessar variáveis de ambiente

  // Load SSL/TLS certificates
  const keyFile = fs.readFileSync('./cert/stock.backend-key.pem');
  const certFile = fs.readFileSync('./cert/stock.backend.pem');

  const httpsOptions = {
    key: keyFile,
    cert: certFile,
  };

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: ['error', 'warn', 'log', 'debug', 'verbose'],
    httpsOptions,
  });

  // --- CONFIGURE BODY PARSER TO INCREASE PAYLOAD LIMIT ---
  // This is crucial for handling larger request bodies (e.g., initial data inserts).
  // The default limit is usually 100KB, which you've exceeded.
  // Set a limit that accommodates your largest expected payload, e.g., '50mb'.
  app.use(json({ limit: '50mb' }));
  app.use(urlencoded({ limit: '50mb', extended: true }));
  // --- END BODY PARSER CONFIGURATION ---

  // --- CORRECT CORS CONFIGURATION ---
  // Ensure 'origin' precisely matches your frontend URL(s).
  // If you have multiple origins (e.g., localhost and a specific IP), use an array.
  const frontendBaseUrl = configService.get<string>('FRONTEND_BASE_URL', 'https://192.168.1.65');
  const frontendPort = configService.get<string>('FRONTEND_PORT', '5173');
  const frontendOrigin = `${frontendBaseUrl}:${frontendPort}`;
  app.enableCors({
    origin: frontendOrigin,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Client-Id'],
    credentials: true,
  });
  // --- END CORS CONFIGURATION ---

  const keycloakIssuer = configService.get<string>('KEYCLOAK_ISSUER');
  console.log(`[Backend Init] KEYCLOAK_ISSUER lido: ${keycloakIssuer}`);

  app.enableShutdownHooks();

  const backendPort = configService.get<number>('BACKEND_PORT', 3000);
  await app.listen(backendPort);
  console.log(`Application is running on: https://localhost:${backendPort} (or your configured host)`);
}
bootstrap();