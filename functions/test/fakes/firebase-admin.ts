/**
 * In-memory stand-in for the parts of firebase-admin the AI integration uses
 * (Firestore docs/collections/queries/transactions/batches, Timestamp, FieldValue,
 * FieldPath, Auth verifyIdToken/getUser). Swapped in by test/run.mjs via an esbuild
 * alias so the real production modules run unchanged against isolated test data.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

export class Timestamp {
  constructor(private readonly ms: number) {}
  static fromMillis(ms: number) {
    return new Timestamp(ms);
  }
  static now() {
    return new Timestamp(Date.now());
  }
  toMillis() {
    return this.ms;
  }
  toDate() {
    return new Date(this.ms);
  }
}

const SERVER_TS = Symbol('serverTimestamp');
const DOC_ID = Symbol('documentId');

export const FieldValue = { serverTimestamp: () => ({ [SERVER_TS]: true }) };
export const FieldPath = { documentId: () => DOC_ID };

function clone(v: any): any {
  if (v instanceof Timestamp) return v;
  if (v && typeof v === 'object' && v[SERVER_TS]) return Timestamp.now();
  if (Array.isArray(v)) return v.map(clone);
  if (v && typeof v === 'object') {
    const out: any = {};
    for (const [k, x] of Object.entries(v)) {
      if (x === undefined) throw new Error(`Firestore rejects undefined (field ${k})`);
      out[k] = clone(x);
    }
    return out;
  }
  return v;
}

function deepMerge(base: any, patch: any): any {
  const out = { ...(base ?? {}) };
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Timestamp) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) {
      out[k] = deepMerge(out[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

/** Test controls. */
export const __store = new Map<string, any>();
export const __control = {
  failReads: false,
  disabledUsers: new Set<string>(),
  reset() {
    __store.clear();
    this.failReads = false;
    this.disabledUsers.clear();
  },
};

function checkRead() {
  if (__control.failReads) throw new Error('UNAVAILABLE: simulated Firestore outage at /internal/path');
}

class DocumentSnapshot {
  constructor(public readonly ref: DocumentReference, private readonly value: any) {}
  get exists() {
    return this.value !== undefined;
  }
  get id() {
    return this.ref.id;
  }
  data() {
    return this.value === undefined ? undefined : clone(this.value);
  }
  get(field: string) {
    return field.split('.').reduce((o: any, k) => (o == null ? undefined : o[k]), this.value);
  }
}

class DocumentReference {
  constructor(public readonly path: string) {
    if (path.split('/').length % 2 !== 0) throw new Error(`Not a document path: ${path}`);
  }
  get id() {
    return this.path.split('/').pop()!;
  }
  async get() {
    checkRead();
    return new DocumentSnapshot(this, __store.get(this.path));
  }
  async set(data: any, opts?: { merge?: boolean }) {
    const v = clone(data);
    __store.set(this.path, opts?.merge ? deepMerge(__store.get(this.path), v) : v);
  }
  async delete() {
    __store.delete(this.path);
  }
}

type Filter = { field: string | symbol; op: string; value: any };

class Query {
  constructor(
    protected readonly colPath: string,
    private readonly filters: Filter[] = [],
    private readonly order: { field: string; dir: 'asc' | 'desc' } | null = null,
    private readonly max: number | null = null
  ) {}
  where(field: string | symbol, op: string, value: any) {
    return new Query(this.colPath, [...this.filters, { field, op, value }], this.order, this.max);
  }
  orderBy(field: string, dir: 'asc' | 'desc' = 'asc') {
    return new Query(this.colPath, this.filters, { field, dir }, this.max);
  }
  limit(n: number) {
    return new Query(this.colPath, this.filters, this.order, n);
  }
  async get() {
    checkRead();
    const depth = this.colPath.split('/').length + 1;
    let docs = Array.from(__store.entries())
      .filter(([p]) => p.startsWith(`${this.colPath}/`) && p.split('/').length === depth)
      .map(([p, v]) => new DocumentSnapshot(new DocumentReference(p), v));
    for (const f of this.filters) {
      docs = docs.filter((d) => {
        const v = f.field === DOC_ID ? d.id : d.get(f.field as string);
        switch (f.op) {
          case '==': return v === f.value;
          case '>=': return v >= f.value;
          case '<=': return v <= f.value;
          case '>': return v > f.value;
          case '<': return v < f.value;
          default: throw new Error(`op ${f.op} not supported in fake`);
        }
      });
    }
    if (this.order) {
      const { field, dir } = this.order;
      docs.sort((a, b) => {
        const x = a.get(field);
        const y = b.get(field);
        const c = x < y ? -1 : x > y ? 1 : 0;
        return dir === 'desc' ? -c : c;
      });
    }
    if (this.max != null) docs = docs.slice(0, this.max);
    return { docs, empty: docs.length === 0, size: docs.length };
  }
}

class CollectionReference extends Query {
  constructor(path: string) {
    super(path);
  }
  doc(id?: string) {
    return new DocumentReference(`${this.colPath}/${id ?? Math.random().toString(36).slice(2)}`);
  }
  async add(data: any) {
    const ref = this.doc();
    await ref.set(data);
    return ref;
  }
}

class Firestore {
  doc(path: string) {
    return new DocumentReference(path);
  }
  collection(path: string) {
    return new CollectionReference(path);
  }
  async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
    const writes: (() => Promise<void>)[] = [];
    const tx = {
      get: (ref: DocumentReference) => ref.get(),
      set: (ref: DocumentReference, data: any, opts?: any) => writes.push(() => ref.set(data, opts)),
      delete: (ref: DocumentReference) => writes.push(() => ref.delete()),
    };
    const result = await fn(tx);
    for (const w of writes) await w();
    return result;
  }
  batch() {
    const writes: (() => Promise<void>)[] = [];
    return {
      set: (ref: DocumentReference, data: any, opts?: any) => writes.push(() => ref.set(data, opts)),
      delete: (ref: DocumentReference) => writes.push(() => ref.delete()),
      commit: async () => {
        for (const w of writes) await w();
      },
    };
  }
}

const firestoreInstance = new Firestore();

export const apps: unknown[] = [];
export function initializeApp() {
  apps.push({});
  return {};
}

export const firestore = Object.assign(() => firestoreInstance, { Timestamp, FieldValue, FieldPath });

/** Test ID tokens look like "test-id-token:<uid>". */
const authInstance = {
  async verifyIdToken(token: string) {
    const m = /^test-id-token:(.+)$/.exec(token);
    if (!m) throw new Error('auth/argument-error');
    return { uid: m[1] };
  },
  async getUser(uid: string) {
    return { uid, disabled: __control.disabledUsers.has(uid) };
  },
};

export const auth = () => authInstance;

export default { apps, initializeApp, firestore, auth };
