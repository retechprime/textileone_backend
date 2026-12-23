import { BadRequestException, CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException, createParamDecorator, HttpException, Controller, Get, Post, Patch, Body, Req, Res, Param } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'crypto';
import { promisify } from 'util';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AppUser, Session, audit, find, insert, one, tx } from './db';

const kdf = promisify(scrypt) as (p: string, s: Buffer, l: number) => Promise<Buffer>;
export async function hash(p: string) { const s = randomBytes(16); return s.toString('hex') + ':' + (await kdf(p, s, 64)).toString('hex'); }
async function verify(p: string, h: string) { const [s, k] = h.split(':'); return timingSafeEqual(await kdf(p, Buffer.from(s, 'hex'), 64), Buffer.from(k, 'hex')); }
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const DUMMY = '00'.repeat(16) + ':' + '00'.repeat(64);

export const ROLES = ['Plant Head', 'Merchandiser', 'PPC Planner', 'Store Keeper', 'Production Supervisor', 'Dye House Master', 'QC Inspector', 'Accounts'] as const;
export type Role = (typeof ROLES)[number];
export interface User { id: number; username: string; name: string; role: Role; must_change: boolean }
/** Who may do what. The Plant Head may do everything. */
export const PERMS: Record<string, Role[]> = {
  'so.write': ['Merchandiser'], 'bom.write': ['Merchandiser', 'PPC Planner'], 'bom.approve': [], 'po.write': ['PPC Planner', 'Store Keeper'], 'po.approve': [],
  store: ['Store Keeper'], production: ['Production Supervisor', 'PPC Planner'], dye: ['Dye House Master'], qc: ['QC Inspector'], dispatch: ['Store Keeper'], finance: ['Accounts'],
  masters: ['Merchandiser', 'PPC Planner', 'Store Keeper'], people: ['Accounts'], sampling: ['Merchandiser'], costing: ['Merchandiser', 'Accounts'], maint: ['Production Supervisor'], admin: [],
};
export const can = (u: User, p: string) => u.role === 'Plant Head' || (PERMS[p] || []).includes(u.role);
export function need(u: User, p: string) {
  if (!can(u, p)) throw new ForbiddenException(`Your role (${u.role}) cannot do this. Ask ${['Plant Head', ...(PERMS[p] || [])].join(' or ')}.`);
}
export const Public = () => SetMetadata('public', true);
export const Me = createParamDecorator((_: unknown, x: ExecutionContext): User => x.switchToHttp().getRequest().user);
export const parse = <S extends z.ZodTypeAny>(s: S, v: unknown): z.output<S> => {
  const r = s.safeParse(v);
  if (!r.success) throw new BadRequestException(r.error.issues.map((i) => `${i.path.join('.') || 'Form'}: ${i.message}`).join('; '));
  return r.data;
};
const COOKIE = 't1_session', HOURS = 12;
const tokenOf = (r: Request) => /(?:^|;\s*)t1_session=([\w-]+)/.exec(r.headers.cookie || '')?.[1];

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private ref: Reflector) {}
  async canActivate(x: ExecutionContext) {
    const r = x.switchToHttp().getRequest();
    // Cross-site forms cannot set a custom header, so this blocks forged requests.
    if (!['GET', 'HEAD'].includes(r.method) && r.headers['x-textileone'] !== '1') throw new ForbiddenException('Missing request header');
    if (this.ref.getAllAndOverride('public', [x.getHandler(), x.getClass()])) return true;
    const t = tokenOf(r); if (!t) throw new UnauthorizedException('Please sign in');
    const s = await one<any>(Session, { token_hash: sha(t), expires_at: { $gt: new Date() } });
    const u = s && (await one<any>(AppUser, { id: s.user_id, active: true }));
    if (!u) throw new UnauthorizedException('Your session has ended. Please sign in again.');
    const user: User = { id: u.id, username: u.username, name: u.name, role: u.role, must_change: u.must_change };
    if (user.must_change && !r.path.startsWith('/api/auth/')) throw new ForbiddenException('Change your password to continue');
    r.user = user; return true;
  }
}
const Pw = z.string().min(10, 'use at least 10 characters').max(200);
const attempts = new Map<string, { n: number; at: number }>();
function throttle(ip: string) {
  const now = Date.now(), a = attempts.get(ip);
  if (attempts.size > 5000) attempts.clear();
  if (!a || now - a.at > 60000) attempts.set(ip, { n: 1, at: now });
  else if (++a.n > 30) throw new HttpException('Too many attempts. Wait a minute and try again.', 429);
}

@Controller('api/auth')
export class AuthController {
  @Public() @Post('login')
  async login(@Body() b: unknown, @Req() r: Request, @Res({ passthrough: true }) res: Response) {
    throttle(r.ip || '');
    const { username, password } = parse(z.object({ username: z.string().min(1).max(100), password: z.string().min(1).max(200) }), b);
    const u = await one<any>(AppUser, { username: username.trim().toLowerCase() });
    const locked = !!u?.locked_until && u.locked_until > new Date();
    const ok = await verify(password, u?.password_hash || DUMMY);
    if (!u || !u.active || !u.password_hash || locked || !ok) {
      // the fifth wrong password in a row locks the account for 15 minutes
      if (u && !locked) await AppUser.updateOne({ id: u.id }, [{ $set: { failed: { $cond: [{ $gte: ['$failed', 4] }, 0, { $add: ['$failed', 1] }] }, locked_until: { $cond: [{ $gte: ['$failed', 4] }, new Date(Date.now() + 15 * 60000), null] } } }]);
      throw new UnauthorizedException(locked ? 'This account is locked for 15 minutes after repeated wrong passwords.' : 'User ID or password is not correct.');
    }
    const t = randomBytes(32).toString('base64url');
    await tx(async (c) => {
      await Session.deleteMany({ expires_at: { $lt: new Date() } }, { session: c });
      await insert(Session, { token_hash: sha(t), user_id: u.id, expires_at: new Date(Date.now() + HOURS * 36e5) }, c);
      await AppUser.updateOne({ id: u.id }, { $set: { failed: 0, locked_until: null, last_login: new Date() } }, { session: c });
      await audit(c, u.id, 'Signed in', u.username);
    });
    res.cookie(COOKIE, t, { httpOnly: true, sameSite: 'lax', secure: process.env.COOKIE_SECURE === 'true', maxAge: HOURS * 36e5, path: '/' });
    return this.pub(u);
  }
  private pub(u: User) { return { id: u.id, username: u.username, name: u.name, role: u.role, mustChange: u.must_change, perms: Object.keys(PERMS).filter((p) => can(u, p)) }; }
  @Get('me') me(@Me() u: User) { return this.pub(u); }
  @Public() @Post('logout')
  async logout(@Req() r: Request, @Res({ passthrough: true }) res: Response) {
    const t = tokenOf(r); if (t) await Session.deleteOne({ token_hash: sha(t) });
    res.clearCookie(COOKIE, { path: '/' }); return { ok: true };
  }
  @Post('password')
  async password(@Me() u: User, @Body() b: unknown, @Req() r: Request) {
    const { current, next } = parse(z.object({ current: z.string(), next: Pw }), b);
    const x = await one<any>(AppUser, { id: u.id });
    if (!(await verify(current, x.password_hash))) throw new BadRequestException('The current password is not correct.');
    if (current === next) throw new BadRequestException('Choose a new password.');
    const h = await hash(next);
    await tx(async (c) => {
      await AppUser.updateOne({ id: u.id }, { $set: { password_hash: h, must_change: false } }, { session: c });
      await Session.deleteMany({ user_id: u.id, token_hash: { $ne: sha(tokenOf(r)!) } }, { session: c });
      await audit(c, u.id, 'Changed password', u.username);
    });
    return { ok: true };
  }
}

@Controller('api/users')
export class UsersController {
  @Get() async list(@Me() u: User) {
    need(u, 'admin');
    const a = await find<any>(AppUser, {});
    return a.map(({ id, username, name, role, active, last_login }) => ({ id, username, name, role, active, last_login: last_login ?? null }))
      .sort((x, y) => Number(y.active) - Number(x.active) || x.name.localeCompare(y.name));
  }
  /** Creates a user with a one-time password that must be changed at first sign-in. */
  @Post() async create(@Me() u: User, @Body() b: unknown) {
    need(u, 'admin');
    const d = parse(z.object({ username: z.string().trim().toLowerCase().regex(/^[a-z0-9._@-]{3,60}$/, 'use 3 to 60 letters, digits, dots or @'), name: z.string().trim().min(2).max(80), role: z.enum(ROLES) }), b);
    const pw = randomBytes(9).toString('base64url'), h = await hash(pw);
    await tx(async (c) => { await insert(AppUser, { username: d.username, name: d.name, role: d.role, password_hash: h }, c); await audit(c, u.id, 'Created user', d.username, d.role); });
    return { username: d.username, password: pw };
  }
  @Patch(':id') async update(@Me() u: User, @Param('id') id: string, @Body() b: unknown) {
    need(u, 'admin');
    const d = parse(z.object({ role: z.enum(ROLES).optional(), active: z.boolean().optional(), reset: z.boolean().optional() }), b), uid = parse(z.coerce.number().int(), id);
    if (uid === u.id) throw new BadRequestException('Ask another Plant Head to change your own account.');
    const pw = d.reset ? randomBytes(9).toString('base64url') : null, h = pw ? await hash(pw) : null;
    return tx(async (c) => {
      const x = await one<any>(AppUser, { id: uid }, c);
      if (!x) throw new BadRequestException('User not found');
      const s: Record<string, unknown> = { failed: 0, locked_until: null };
      if (d.role !== undefined) s.role = d.role; if (d.active !== undefined) s.active = d.active; if (h) { s.password_hash = h; s.must_change = true; }
      await AppUser.updateOne({ id: uid }, { $set: s }, { session: c, runValidators: true });
      if (d.active === false || pw) await Session.deleteMany({ user_id: uid }, { session: c });
      await audit(c, u.id, pw ? 'Reset password' : 'Changed user', x.username, JSON.stringify({ role: d.role, active: d.active }));
      return { username: x.username, password: pw };
    });
  }
}
