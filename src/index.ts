/*
 * dsh-root-access — per-session root access for DeepSeek Harness.
 * Copyright (C) 2026 the dsh-root-access authors
 *
 * This file is part of dsh-root-access.
 *
 * dsh-root-access is free software: you can redistribute it and/or modify
 * it under the terms of the Mozilla Public License, version 2.0, as
 * published by the Mozilla Foundation.
 *
 * dsh-root-access is distributed in the hope that it will be useful, but
 * WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the Mozilla
 * Public License, version 2.0, for more details.
 *
 * You should have received a copy of the Mozilla Public License, version 2.0,
 * along with dsh-root-access. If not, see <https://mozilla.org/MPL/2.0/>.
 *
 * SPDX-License-Identifier: MPL-2.0
 */

/**
 * The root-access capability (`ctx.rootAccess`). It owns one elevated broker
 * per root-mode Session: selecting a root-access permission preset authenticates
 * once through `run0` (or `pkexec`, `nspawn`, or a deployment command), and every
 * later shell command and file operation for that Session is served by the same
 * uid-0 process until the Session is disposed or switches away.
 * @module @deepseek-ai/dsh-root-access
 */

import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import type { Server, Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Session, SessionId, SessionEvent } from '@deepseek-ai/dsh-session'
// Type-only: declaration-merges `ctx.permissionPresets` for lazy root-mode detection.
import type {} from '@deepseek-ai/dsh-permission-presets'
import type { ShellExecSpec } from '@deepseek-ai/dsh-shell'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-working-directory'
import { resolveLaunch } from './backend.ts'
import type { RootBackendKind } from './backend.ts'
import { BrokerConnection } from './broker.ts'
import { RootAccessError } from './errors.ts'
import { RootFileSystem } from './fs.ts'
import { LineFramer, encodeFrame } from './protocol.ts'
import type { RootRequest } from './protocol.ts'
import type { SessionFileSystem } from './types.ts'

export type { RootBackendKind } from './backend.ts'
export { ROOT_ACCESS_ERROR_CODES, RootAccessError } from './errors.ts'
export type { RootAccessErrorCode } from './errors.ts'
export { findExecutable, resolveLaunch } from './backend.ts'
export type { RootFileSystem } from './fs.ts'
export type { SessionFileSystem } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    rootAccess: RootAccessService
  }
}

/** Plugin configuration. */
export interface Config {
  /** Elevation route; `auto` probes run0, then pkexec, then a configured nspawn root. */
  backend: RootBackendKind
  /** Prefix argv for `backend: 'command'`, e.g. `['sudo', '-n']`. */
  command: string[]
  /** Root filesystem directory for `backend: 'nspawn'`. */
  nspawnDirectory: string
  /** Extra argv inserted before the broker entry for `backend: 'nspawn'`. */
  nspawnArgs: string[]
  /** Broker entry override; empty resolves the package's built `helper.js`. */
  helperEntry: string
  /** Node executable for the broker; empty uses the harness process's own Node. */
  nodePath: string
  /** How long the user has to complete authentication before the launch fails. */
  startupTimeoutMs: number
  /** Grace period between the broker's SIGTERM and SIGKILL of a command group. */
  killGraceMs: number
}

/** One relay's exec request on the user socket. */
interface RelayFrame extends RootRequest {
  /** Session whose broker owns this command. */
  sessionId: string
}

/**
 * Owns root-mode Session registration, broker lifecycle, the private relay
 * socket, and the model-visible privilege context. It is mounted wherever the
 * `root-access` permission preset may be selected; without this service that
 * preset fails loudly instead of silently running as the invoking user.
 */
export class RootAccessService extends Service {
  // Inline schema call: the config catalog walks `static Config` statically.
  static Config: z<Config> = z.object({
    backend: z.union(['auto', 'run0', 'pkexec', 'nspawn', 'command'] as const).default('auto'),
    command: z.array(z.string()).default([]),
    nspawnDirectory: z.string().default(''),
    nspawnArgs: z.array(z.string()).default([]),
    helperEntry: z.string().default(''),
    nodePath: z.string().default(''),
    startupTimeoutMs: z.number().default(180_000),
    killGraceMs: z.number().default(5_000),
  })

  /**
   * Startup-guard smoke compatibility. The guard probes `default.apply`, which a
   * bare class answers with `Function.prototype.apply`, then invokes the class
   * without `new`. Mounting through the context makes that probe side-effect
   * free; the real Loader constructs this class directly and never calls this.
   * @param ctx - the composition context to mount the service on.
   * @param config - the plugin configuration.
   */
  static override apply(ctx: Context, config: Config): void {
    ctx.plugin(RootAccessService, config)
  }

  private readonly helperEntry: string
  private readonly relayEntry: string
  private readonly nodePath: string
  private readonly nodeArgs: readonly string[]
  private readonly marked = new Set<string>()
  private readonly sessionsById = new Map<string, Session>()
  private readonly brokers = new Map<string, BrokerConnection>()
  private readonly starting = new Map<string, Promise<BrokerConnection>>()
  private readonly fileSystems = new Map<string, RootFileSystem>()
  private readonly launchDir: string
  private readonly socketDir: string
  private readonly socketPath: string
  private server: Server | undefined
  private closed = false

  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'rootAccess')
    const built = (name: string): string => fileURLToPath(new URL(
      import.meta.url.endsWith('.ts') ? `./${name}.ts` : `./${name}.js`,
      import.meta.url,
    ))
    this.helperEntry = config.helperEntry === '' ? built('helper') : config.helperEntry
    this.relayEntry = built('relay')
    this.nodePath = config.nodePath === '' ? process.execPath : config.nodePath
    // A source launch runs `src/helper.ts`; the broker needs the same loader
    // the harness itself was started with. Built packages run plain `lib/helper.js`.
    this.nodeArgs = import.meta.url.endsWith('.ts') ? ['--import', import.meta.resolve('tsx/esm')] : []
    this.launchDir = mkdtempSync(join(tmpdir(), 'dsh-root-access-'))
    this.socketDir = mkdtempSync(join(tmpdir(), 'dsh-root-relay-'))
    this.socketPath = join(this.socketDir, 'relay.sock')
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.ctx
    // Windows has no filesystem Unix sockets, and no supported elevation
    // route here; the service stays inert and start() reports the platform.
    if (process.platform !== 'win32') {
      this.server = createServer((socket) => { this.serveRelay(socket) })
      await new Promise<void>((resolve, reject) => {
        this.server?.once('error', reject)
        this.server?.listen(this.socketPath, () => { resolve() })
      })
      this.server.unref()
    }

    ctx.on('session/disposed', (session: Session) => { this.release(session.id) }, true)
    // Switching to any other preset must stop the broker even when the switch
    // came from the base `/permission` command rather than this plugin's path.
    ctx.on('session/event', (session: Session, event: SessionEvent) => {
      if (event.type === 'permission/preset' && event.data.preset !== 'root-access') this.release(session.id)
    })
    ctx.inject(['systemPrompt'], (scope: Context) => {
      scope.systemPrompt.context({
        name: 'root-access:privilege',
        order: scope.systemPrompt.getContextOrder('SANDBOX_POLICY') + 1,
        text: (context) => {
          const session = context.agent?.session
          if (session === undefined || !this.isRootMode(session)) return ''
          return 'Current privilege: root (uid 0). Shell commands and file operations for this session run through '
            + 'a run0-authenticated root broker; they are not confined by the DSH file sandbox and they may modify '
            + 'any host path the root account can modify. Prefer the narrowest command that completes the task.'
        },
      })
    })
    ctx.effect(() => () => { this.shutdown() }, 'rootAccess.server')
  }

  /**
   * Whether the Session is in root mode, from an explicit mark or from the
   * durable preset the Session currently carries. The preset check keeps the
   * `/permission` command and restored Sessions working without this plugin's
   * own switch path.
   */
  private isRootMode(session: Session): boolean {
    if (this.marked.has(session.id)) return true
    return this.ctx.get('permissionPresets')?.current(session) === 'root-access'
  }

  /**
   * Register a Session as root-mode without authenticating yet. The permission
   * preset service calls this when it records or restores the preset; the first
   * command or file operation then authenticates lazily.
   * @param session - the live Session whose preset selects root access.
   */
  mark(session: Session): void {
    if (this.closed) throw new RootAccessError('root-access: service is disposed', 'ROOT_ACCESS_PROTOCOL')
    this.marked.add(session.id)
    this.sessionsById.set(session.id, session)
  }

  /**
   * Remove root-mode registration and stop the Session's broker.
   * @param session - the Session that switched to a non-root preset or is being created again.
   */
  unmark(session: Session): void {
    this.marked.delete(session.id)
    this.sessionsById.delete(session.id)
    this.fileSystems.delete(session.id)
    this.release(session.id)
  }

  /**
   * Whether this Session is registered as root-mode.
   * @param sessionId - the branded Session id from the sandbox policy.
   * @returns true when the Session is marked for root access.
   */
  isMarked(sessionId: string): boolean {
    return this.marked.has(sessionId)
  }

  /**
   * Authenticate and start the Session's broker. Idempotent; concurrent calls
   * share one launch.
   * @param session - the Session to elevate.
   */
  async activate(session: Session): Promise<void> {
    this.mark(session)
    await this.ensure(session.id)
  }

  /**
   * The Session's root filesystem, or undefined when the Session is not in
   * root-mode. Every method authenticates lazily through {@link ensure}.
   * @param session - the calling Session.
   * @returns the provider bound to this Session's broker.
   */
  fsFor(session: Session): SessionFileSystem | undefined {
    if (!this.isRootMode(session)) return undefined
    this.sessionsById.set(session.id, session)
    let fs = this.fileSystems.get(session.id)
    if (fs === undefined) {
      fs = new RootFileSystem(
        (method, params, signal) => this.call(session.id, method, params, signal),
        this.workspaceRoot(session),
      )
      this.fileSystems.set(session.id, fs)
    }
    return fs
  }

  /**
   * The root filesystem for a Session id, for consumers that carry the id in a
   * per-call policy rather than a live Session object.
   * @param sessionId - the branded Session id from the sandbox policy.
   * @returns the provider, or undefined when the Session is not in root-mode.
   */
  fsForSession(sessionId: SessionId): SessionFileSystem | undefined {
    const session = this.sessionsById.get(sessionId) ?? this.ctx.get('sessions')?.get(sessionId)
    return session === undefined ? undefined : this.fsFor(session)
  }

  /**
   * Build the argv that runs one command through this Session's broker, or
   * undefined when the Session is not in root-mode.
   * @param sessionId - calling Session id from the resolved sandbox policy.
   * @param spec - the resolved shell spec whose command, cwd, env, and stdin
   *   travel to the broker.
   * @returns the relay argv for the executor, or undefined for a normal command.
   */
  async relayArgv(sessionId: SessionId, spec: ShellExecSpec): Promise<string[] | undefined> {
    const session = this.sessionsById.get(sessionId) ?? this.ctx.get('sessions')?.get(sessionId)
    if (session === undefined || !this.isRootMode(session)) return undefined
    this.sessionsById.set(sessionId, session)
    await this.ensure(sessionId)
    const requestPath = join(this.socketDir, `exec-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.json`)
    writeFileSync(requestPath, JSON.stringify({
      sessionId,
      command: spec.command,
      cwd: spec.workdir,
      env: { ...spec.env, ...spec.dshEnv },
    }), { mode: 0o600 })
    return [this.nodePath, ...this.nodeArgs, this.relayEntry, this.socketPath, requestPath]
  }

  /**
   * Send one filesystem request to the Session's broker.
   * @param sessionId - the branded Session whose broker serves the request.
   * @param method - `fs.*` method name.
   * @param params - JSON-serializable method parameters.
   * @param signal - cancels the local wait; the broker-side operation is unaffected.
   * @returns the broker's typed result.
   */
  async call<T>(sessionId: string, method: string, params: unknown, signal?: AbortSignal): Promise<T> {
    const broker = await this.ensure(sessionId)
    return broker.request<T>(method, params, signal)
  }

  /** Stop one Session's broker and forget its registration. */
  private release(sessionId: string): void {
    this.marked.delete(sessionId)
    this.sessionsById.delete(sessionId)
    this.fileSystems.delete(sessionId)
    this.brokers.get(sessionId)?.close()
    this.brokers.delete(sessionId)
  }

  /** Return the live broker, starting it when necessary. */
  private async ensure(sessionId: string): Promise<BrokerConnection> {
    const existing = this.brokers.get(sessionId)
    if (existing !== undefined) return existing
    let pending = this.starting.get(sessionId)
    if (pending === undefined) {
      pending = this.start(sessionId).finally(() => { this.starting.delete(sessionId) })
      this.starting.set(sessionId, pending)
    }
    return pending
  }

  /** Spawn and authenticate one broker. */
  private async start(sessionId: string): Promise<BrokerConnection> {
    if (this.closed) throw new RootAccessError('root-access: service is disposed', 'ROOT_ACCESS_PROTOCOL')
    if (process.platform === 'win32') {
      throw new RootAccessError(
        'root-access: this platform has no supported elevation route; root access requires Linux with '
        + 'systemd-run0 (systemd >= 254), pkexec, or a systemd-nspawn root filesystem.',
        'ROOT_ACCESS_UNAVAILABLE',
      )
    }
    const session = this.sessionsById.get(sessionId)
    if (session === undefined) {
      throw new RootAccessError(`root-access: no live Session "${sessionId}" is registered for root access`, 'ROOT_ACCESS_NOT_ARMED')
    }
    const configPath = join(this.launchDir, `launch-${sessionId.replaceAll(/[^A-Za-z0-9_.-]/g, '_')}.json`)
    writeFileSync(configPath, JSON.stringify({
      cwd: this.workspaceRoot(session),
      killGraceMs: this.config.killGraceMs,
    }), { mode: 0o600 })
    const launch = resolveLaunch({
      kind: this.config.backend,
      command: this.config.command,
      nspawnDirectory: this.config.nspawnDirectory,
      nspawnArgs: this.config.nspawnArgs,
      node: this.nodePath,
      nodeArgs: this.nodeArgs,
      helper: this.helperEntry,
      configPath,
      unitName: sessionId.slice(0, 32),
    })
    const [program, ...args] = launch.argv as [string, ...string[]]
    const child = spawn(program, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd: '/',
      env: process.env,
    })
    const broker = new BrokerConnection(child)
    try {
      const ready = await withTimeout(broker.ready, this.config.startupTimeoutMs, () => {
        broker.close()
        return new RootAccessError(
          `root-access: ${launch.backend} did not start the broker within ${this.config.startupTimeoutMs} ms. `
          + 'Complete the authentication prompt, or start a polkit agent (for example '
          + 'polkit-gnome-authentication-agent-1) and retry.',
          'ROOT_ACCESS_TIMEOUT',
        )
      })
      this.verifyPrivilege(ready)
      this.brokers.set(sessionId, broker)
      return broker
    } catch (error: unknown) {
      broker.close()
      if (error instanceof RootAccessError) throw error
      throw new RootAccessError(
        `root-access: ${launch.backend} failed to start the broker: ${error instanceof Error ? error.message : String(error)}`
        + (broker.diagnostics.trim() === '' ? '' : `\n${broker.diagnostics.trim()}`),
        'ROOT_ACCESS_AUTH_FAILED',
        { cause: error },
      )
    } finally {
      rmSync(configPath, { force: true })
    }
  }

  /**
   * Reject a broker that did not acquire uid 0. Subclasses may relax this for
   * a mechanics test; production compositions must keep it.
   * @param ready - the broker's self-reported pid and effective uid.
   */
  protected verifyPrivilege(ready: { uid: number }): void {
    if (ready.uid === 0) return
    throw new RootAccessError(
      `root-access: the broker started as uid ${ready.uid}, not 0. `
      + 'The selected backend did not elevate; use run0, pkexec, or a command prefix that really escalates.',
      'ROOT_ACCESS_AUTH_FAILED',
    )
  }

  /** Serve one relay connection: forward its command to the owning broker. */
  private serveRelay(socket: Socket): void {
    const framer = new LineFramer()
    const handles = new Map<number, { kill(): void }>()
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => {
      for (const line of framer.push(chunk)) {
        if (line.trim() === '') continue
        let frame: RelayFrame
        try {
          frame = JSON.parse(line) as RelayFrame
        } catch {
          socket.destroy()
          return
        }
        void this.handleRelay(frame, socket, handles)
      }
    })
    socket.on('close', () => {
      for (const handle of handles.values()) handle.kill()
      handles.clear()
    })
    socket.on('error', () => {
      for (const handle of handles.values()) handle.kill()
      handles.clear()
    })
  }

  /** Start or stop one relay-owned command. */
  private async handleRelay(
    frame: RelayFrame,
    socket: Socket,
    handles: Map<number, { kill(): void }>,
  ): Promise<void> {
    if (frame.method === 'kill') {
      handles.get(frame.id)?.kill()
      return
    }
    if (frame.method !== 'exec') {
      socket.write(encodeFrame({ id: frame.id, ok: false, error: { code: 'ROOT_ACCESS_PROTOCOL', message: `relay sent unknown method "${frame.method}"` } }))
      return
    }
    let broker: BrokerConnection
    try {
      broker = await this.ensure(frame.sessionId)
    } catch (error: unknown) {
      socket.write(encodeFrame({
        id: frame.id,
        ok: false,
        error: { code: 'ROOT_ACCESS_NOT_ARMED', message: error instanceof Error ? error.message : String(error) },
      }))
      return
    }
    const handle = broker.exec(frame.params, {
      stdout: (data) => { socket.write(encodeFrame({ event: 'stdout', id: frame.id, data: data.toString('base64') })) },
      stderr: (data) => { socket.write(encodeFrame({ event: 'stderr', id: frame.id, data: data.toString('base64') })) },
    })
    handles.set(frame.id, handle)
    void handle.done.then(({ code, signal }) => {
      handles.delete(frame.id)
      if (!socket.destroyed) socket.write(encodeFrame({ event: 'exit', id: frame.id, code, signal }))
    })
  }

  /** The Session's workspace root, which is also the broker's default cwd. */
  private workspaceRoot(session: Session): string {
    return this.ctx.get('workingDirectory')?.get(session) ?? session.header.cwd ?? process.cwd()
  }

  /** Stop every broker and remove the private directories. */
  private shutdown(): void {
    if (this.closed) return
    this.closed = true
    for (const broker of this.brokers.values()) broker.close()
    this.brokers.clear()
    this.server?.close()
    this.server = undefined
    rmSync(this.launchDir, { recursive: true, force: true })
    rmSync(this.socketDir, { recursive: true, force: true })
  }
}

/** Await one promise with a deadline; `onTimeout` produces the failure. */
function withTimeout<T>(promise: Promise<T>, ms: number, onTimeout: () => Error): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => { reject(onTimeout()) }, ms)
    timer.unref()
    promise.then(
      (value) => { clearTimeout(timer); resolve(value) },
      (error: unknown) => { clearTimeout(timer); reject(error instanceof Error ? error : new Error(String(error))) },
    )
  })
}

export default RootAccessService
