// The API description (docs/06 §1.3, 07 §3.2): OpenAPI 3.0.3 made from the routes' own TypeBox
// schemas, the one contract the TypeScript and Dart clients are generated from. A schema exported by
// core-protocol becomes a named component (found by identity, so nested ones are named too); the rest
// stays inline. JSON Schema the 3.0 dialect lacks is rewritten: `const` as a one-value enum, a union
// with null as `nullable`, a union of literals as an enum, a union of objects as one component per
// kind (tagged: `oneOf` with a discriminator), `patternProperties` as `additionalProperties`. Only the clients' API (`/v1`) is described: executors and plugins call their
// own (`/v1/runner`, `/v1/host`), a connector service fetches built files by links (`/v1/artifacts`).
import * as protocol from '@cloudcraft/core-protocol';
import type { RouteOptions } from 'fastify';

type Json = Record<string, unknown>;
type Schema = Json;

const OUT_OF_SCOPE = [/^\/v1\/runner\//, /^\/v1\/host\//, /^\/v1\/artifacts\//];
/** the sign-in routes: no bearer token yet */
const PUBLIC = [/^\/v1\/auth\//, /^\/v1\/invitations\//, /^\/v1\/bootstrap$/];
const METHODS = ['get', 'put', 'post', 'delete', 'patch'] as const;
const STATUS: Record<string, string> = { '201': 'Created', '202': 'Accepted' };

const words = (s: string) => s.split(/[^A-Za-z0-9]+/).filter(Boolean);
const pascal = (s: string) =>
  words(s)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join('');

const typeOf = (v: unknown) =>
  typeof v === 'number' ? (Number.isInteger(v) ? 'integer' : 'number') : typeof v;

/** an object or a set of choices: what is worth a name in a client (a string or a number is not) */
const nameable = (s: Json) =>
  s.type === 'object' ||
  Array.isArray(s.enum) ||
  (Array.isArray(s.anyOf) &&
    (s.anyOf as Json[]).some((x) => x.type === 'object' || x.const !== undefined));

/**
 * The schemas core-protocol exports: by identity, else by their JSON (`Type.Optional` copies one), the
 * first name each is exported under.
 */
class Names {
  private readonly byObject = new Map<object, string>();
  private readonly byJson = new Map<string, string>();
  constructor() {
    for (const [name, v] of Object.entries(protocol)) {
      if (!v || typeof v !== 'object' || Array.isArray(v) || !nameable(v as Json)) continue;
      if (!this.byObject.has(v)) this.byObject.set(v, name);
      const json = JSON.stringify(v);
      if (!this.byJson.has(json)) this.byJson.set(json, name);
    }
  }
  get(s: Json) {
    return this.byObject.get(s) ?? (nameable(s) ? this.byJson.get(JSON.stringify(s)) : undefined);
  }
}

const COPIED = [
  'type',
  'format',
  'enum',
  'default',
  'description',
  'title',
  'minimum',
  'maximum',
  'multipleOf',
  'minLength',
  'maxLength',
  'pattern',
  'minItems',
  'maxItems',
  'uniqueItems',
  'minProperties',
  'maxProperties',
  'required',
] as const;

class Converter {
  readonly components = new Map<string, Schema>();
  private readonly pending: [string, Json][] = [];
  constructor(private readonly named: Names) {}

  /** a schema of a route or a component, in the 3.0 dialect */
  schema(s: Json, own?: string): Schema {
    const name = this.named.get(s);
    if (name && name !== own) return { $ref: this.ref(name, s) };
    const anyOf = s.anyOf as Json[] | undefined;
    if (anyOf) return this.union(anyOf, s, own);
    const out: Schema = {};
    for (const k of COPIED) if (s[k] !== undefined) out[k] = s[k];
    // a fixed true / false is still a boolean to a client (generators make a string enum of it)
    if (s.const !== undefined && typeof s.const !== 'boolean') out.enum = [s.const];
    // an enum of strings (TypeBox writes none): the clients make a string enum of it
    if (out.enum && !out.type) out.type = typeOf((out.enum as unknown[])[0]);
    if (s.type === 'null') return { nullable: true };
    if (s.properties) {
      out.properties = Object.fromEntries(
        Object.entries(s.properties as Record<string, Json>).map(([k, v]) => [k, this.schema(v)]),
      );
    }
    const pattern = s.patternProperties as Record<string, Json> | undefined;
    if (pattern) out.additionalProperties = this.schema(Object.values(pattern)[0]!);
    else if (typeof s.additionalProperties === 'object')
      out.additionalProperties = this.schema(s.additionalProperties as Json);
    else if (s.additionalProperties === false) out.additionalProperties = false;
    // a tuple (TypeBox: prefixItems) of one kind: an array of it, its length fixed by min/max
    const items = (s.prefixItems ?? s.items) as Json | Json[] | undefined;
    if (Array.isArray(items)) out.items = items.length ? this.schema(items[0]!) : {};
    else if (items) out.items = this.schema(items);
    if (s.type === 'array' && !out.items) out.items = {};
    if (s.allOf) out.allOf = (s.allOf as Json[]).map((x) => this.schema(x));
    if (s.oneOf) out.anyOf = (s.oneOf as Json[]).map((x) => this.schema(x));
    return out;
  }

  private union(anyOf: Json[], s: Json, own?: string): Schema {
    const some = anyOf.filter((x) => x.type !== 'null');
    if (own && some.length > 1 && some.every((x) => x.type === 'object' && x.properties))
      return this.variants(own, some, s);
    const nullable = some.length < anyOf.length;
    const extra: Schema = {};
    for (const k of ['description', 'default'] as const) if (s[k] !== undefined) extra[k] = s[k];
    if (nullable) extra.nullable = true;
    // literals of one type: an enum
    const type = some[0]?.type;
    if (some.length && some.every((x) => x.const !== undefined && x.type === type))
      return { type, enum: some.map((x) => x.const), ...extra };
    if (some.length === 1) {
      const one = this.schema(some[0]!);
      // nothing may stand beside a $ref in 3.0
      return one.$ref && Object.keys(extra).length
        ? { allOf: [one], ...extra }
        : { ...one, ...extra };
    }
    return { anyOf: some.map((x) => this.schema(x)), ...extra };
  }

  /**
   * A named union of objects: each kind of object a component of its own, named by its tag's value
   * (`kind`: x → <Name>X) or, untagged, by the key only it has (BrowserStepGoto).
   * A client then gets one class per kind, with its own fields and enums, and a tag to pick it by.
   */
  private variants(own: string, some: Json[], s: Json): Schema {
    const props = (x: Json) => x.properties as Record<string, Json>;
    const tag = Object.keys(props(some[0]!)).find((k) =>
      some.every((x) => props(x)[k]?.const !== undefined && (x.required as string[]).includes(k)),
    );
    const names = some.map((x) => {
      const key = tag
        ? String(props(x)[tag]!.const)
        : (x.required as string[]).find((k) => some.every((y) => y === x || !props(y)[k]));
      return key ? own + pascal(key) : undefined;
    });
    if (names.some((n) => !n || this.components.has(n)) || new Set(names).size < names.length)
      return { anyOf: some.map((x) => this.schema(x)) };
    const refs = some.map((x, i) => ({ $ref: this.ref(names[i]!, x) }));
    const out: Schema = s.description ? { description: s.description } : {};
    if (!tag) return { ...out, anyOf: refs };
    return {
      ...out,
      oneOf: refs,
      discriminator: {
        propertyName: tag,
        mapping: Object.fromEntries(some.map((x, i) => [props(x)[tag]!.const, refs[i]!.$ref])),
      },
    };
  }

  private ref(name: string, s: Json): string {
    if (!this.components.has(name)) {
      this.components.set(name, {});
      this.pending.push([name, s]);
    }
    return `#/components/schemas/${name}`;
  }

  /** converts the components named so far, and those they name in turn */
  drain() {
    for (let next = this.pending.shift(); next; next = this.pending.shift())
      this.components.set(next[0], this.schema(next[1], next[0]));
  }
}

/** `GET /v1/workspaces/{ws}/tickets/{id}` → getWorkspacesTicketsById: stable, readable, unique */
function operationId(method: string, path: string) {
  const parts = path
    .replace(/^\/v1\//, '')
    .split('/')
    .filter((p) => !/^\{ws\}$/.test(p))
    .map((p) => (p.startsWith('{') ? `By${pascal(p)}` : pascal(p)));
  return method + parts.join('');
}

/** what a group of operations is called: the first word after the workspace */
function tagOf(path: string) {
  const parts = path.replace(/^\/v1\//, '').split('/');
  const i = parts[0] === 'workspaces' && parts[1] === '{ws}' && parts[2] ? 2 : 0;
  return parts[i]!;
}

interface RouteSchema {
  params?: Json;
  querystring?: Json;
  headers?: Json;
  body?: Json;
  response?: Record<string, Json>;
}

/** The description of the routes declared. */
export function openApiOf(routes: RouteOptions[]) {
  const c = new Converter(new Names());
  const paths: Record<string, Record<string, Json>> = {};
  const error = c.schema(protocol.ApiError as unknown as Json);
  for (const r of routes) {
    if (
      !r.url.startsWith('/v1/') ||
      r.url.includes('*') ||
      (r as { websocket?: boolean }).websocket
    )
      continue;
    if (OUT_OF_SCOPE.some((x) => x.test(r.url))) continue;
    const path = r.url.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
    const schema = (r.schema ?? {}) as RouteSchema;
    for (const m of [r.method].flat()) {
      const method = String(m).toLowerCase();
      if (!(METHODS as readonly string[]).includes(method)) continue;
      const parameters: Json[] = [];
      for (const [where, s] of [
        ['path', schema.params],
        ['query', schema.querystring],
        ['header', schema.headers],
      ] as const) {
        if (!s?.properties) continue;
        const required = new Set((s.required as string[] | undefined) ?? []);
        for (const [name, p] of Object.entries(s.properties as Record<string, Json>))
          parameters.push({
            name,
            in: where,
            required: where === 'path' || required.has(name),
            schema: c.schema(p),
          });
      }
      const responses: Record<string, Json> = {};
      for (const [code, s] of Object.entries(schema.response ?? {})) {
        // a file answered in its own type (Fastify's `content`: one schema per type), else JSON
        const by = (s.content as Record<string, { schema: Json }> | undefined) ?? {
          'application/json': { schema: s },
        };
        responses[code] =
          code === '204'
            ? { description: 'No content' }
            : {
                description: STATUS[code] ?? 'OK',
                content: Object.fromEntries(
                  Object.entries(by).map(([type, x]) => [type, { schema: c.schema(x.schema) }]),
                ),
              };
      }
      // what the route answers is not described yet (07 M3a: the mobile client's first)
      if (!Object.keys(responses).length) responses['200'] = { description: 'OK' };
      responses.default = {
        description: 'ApiError',
        content: { 'application/json': { schema: error } },
      };
      paths[path] ??= {};
      paths[path][method] = {
        operationId: operationId(method, path),
        tags: [tagOf(path)],
        ...(PUBLIC.some((x) => x.test(r.url)) ? { security: [] } : {}),
        ...(parameters.length ? { parameters } : {}),
        ...(schema.body
          ? {
              requestBody: {
                required: true,
                // a file sent as the body in its own type, read as it comes; else JSON
                content: schema.body.content
                  ? Object.fromEntries(
                      Object.keys(schema.body.content).map((type) => [
                        type,
                        { schema: { type: 'string', format: 'binary' } },
                      ]),
                    )
                  : { 'application/json': { schema: c.schema(schema.body) } },
              },
            }
          : {}),
        responses,
      };
    }
  }
  c.drain();
  const sorted = <T>(o: Record<string, T>) =>
    Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return {
    openapi: '3.0.3',
    info: {
      title: 'CloudCraft API',
      version: '1',
      description: 'The clients’ API (docs/06 §1.3). Generated by pnpm gen; do not edit.',
    },
    servers: [{ url: '/' }],
    security: [{ bearer: [] }],
    paths: sorted(paths),
    components: {
      securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } },
      schemas: sorted(Object.fromEntries(c.components)),
    },
  };
}
