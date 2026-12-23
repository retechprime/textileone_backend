import 'reflect-metadata';
import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import * as fs from 'fs';
import * as path from 'path';
import { AuthController, AuthGuard, UsersController } from './auth';
import { BomController } from './bom';
import { connect, disconnect } from './db';
import { InsightController } from './insight';
import { RegistersController } from './registers';
import { seed } from './seed';

/** Turns database rule violations into plain messages and hides internal errors. */
@Catch()
class Errors implements ExceptionFilter {
  catch(e: any, h: ArgumentsHost) {
    const res = h.switchToHttp().getResponse(); let code = 500, message = 'Something went wrong. Please try again.';
    if (e instanceof HttpException) { code = e.getStatus(); const r: any = e.getResponse(); message = typeof r === 'string' ? r : Array.isArray(r.message) ? r.message.join('; ') : r.message || e.message; }
    else if (e?.code === 11000) { code = 409; message = 'That name or number already exists.'; }
    else if (e?.name === 'ValidationError' || e?.name === 'CastError') { code = 400; message = 'One of the values is not allowed. Check the form.'; }
    else if (e?.code === 112 || e?.hasErrorLabel?.('TransientTransactionError')) { code = 409; message = 'Someone else saved at the same moment. Please try again.'; }
    if (code >= 500) console.error(e);
    if (!res.headersSent) res.status(code).json({ message });
  }
}
@Module({ controllers: [AuthController, UsersController, BomController, RegistersController, InsightController], providers: [{ provide: APP_GUARD, useClass: AuthGuard }] })
class AppModule {}

async function start() {
  await connect(); await seed();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn', 'log'] });
  app.set('trust proxy', +(process.env.TRUST_PROXY || 0)); app.useGlobalFilters(new Errors()); app.enableShutdownHooks();
  app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", 'data:'], fontSrc: ["'self'", 'data:'], upgradeInsecureRequests: null } }, strictTransportSecurity: process.env.COOKIE_SECURE === 'true' }));
  const web = process.env.WEB_DIR || path.join(__dirname, '..', '..', 'web', 'dist');
  if (fs.existsSync(web)) {
    app.useStaticAssets(web, { index: false, setHeaders: (r, f) => r.setHeader('Cache-Control', f.includes(`${path.sep}assets${path.sep}`) ? 'public,max-age=31536000,immutable' : 'no-cache') });
    app.use((q: any, r: any, next: any) => (q.method === 'GET' && !/^\/(api|assets)\//.test(q.path) ? r.set('Cache-Control', 'no-cache').sendFile(path.join(web, 'index.html')) : next()));
  }
  app.use('/api', (_q: any, r: any, next: any) => { r.set('Cache-Control', 'no-store'); next(); });
  await app.listen(+(process.env.PORT || 8080), '0.0.0.0');
}
start().catch((e) => { console.error('Could not start:', e.message); disconnect().finally(() => process.exit(1)); });
