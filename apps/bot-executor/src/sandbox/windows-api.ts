// The Windows calls the process sandbox needs (docs/06 §5.3), through koffi: no program of our own to
// sign and ship. Loaded only on Windows, when first called.
import { createRequire } from 'node:module';

type Koffi = typeof import('koffi');
/** a handle or an address, as koffi gives them */
export type Ptr = bigint | null;

const STARTF_USESHOWWINDOW = 0x1;
const STARTF_USESTDHANDLES = 0x100;
const DACL_SECURITY_INFORMATION = 4;
const SE_FILE_OBJECT = 1;

function load() {
  const koffi = createRequire(import.meta.url)('koffi') as Koffi;
  const kernel32 = koffi.load('kernel32.dll');
  const advapi32 = koffi.load('advapi32.dll');
  const userenv = koffi.load('userenv.dll');
  const user32 = koffi.load('user32.dll');
  const ntdll = koffi.load('ntdll.dll');

  const STARTUPINFO = koffi.struct('CC_STARTUPINFO', {
    cb: 'uint32_t',
    reserved: 'void *',
    desktop: 'void *',
    title: 'void *',
    x: 'uint32_t',
    y: 'uint32_t',
    width: 'uint32_t',
    height: 'uint32_t',
    columns: 'uint32_t',
    rows: 'uint32_t',
    fill: 'uint32_t',
    flags: 'uint32_t',
    show: 'uint16_t',
    reserved2Size: 'uint16_t',
    reserved2: 'void *',
    stdin: 'void *',
    stdout: 'void *',
    stderr: 'void *',
  });
  const STARTUPINFOEX = koffi.struct('CC_STARTUPINFOEX', {
    info: STARTUPINFO,
    attributes: 'void *',
  });
  koffi.struct('CC_PROCESS', {
    process: 'void *',
    thread: 'void *',
    pid: 'uint32_t',
    tid: 'uint32_t',
  });
  const SID_AND_ATTRIBUTES = koffi.struct('CC_SID', { sid: 'void *', attributes: 'uint32_t' });
  const SECURITY_CAPABILITIES = koffi.struct('CC_CAPABILITIES', {
    sid: 'void *',
    capabilities: 'void *',
    count: 'uint32_t',
    reserved: 'uint32_t',
  });
  koffi.struct('CC_UNICODE', { length: 'uint16_t', max: 'uint16_t', text: 'const char16_t *' });
  const OBJECT_ATTRIBUTES = koffi.struct('CC_OBJECT', {
    length: 'uint32_t',
    root: 'void *',
    name: 'CC_UNICODE *',
    attributes: 'uint32_t',
    descriptor: 'void *',
    quality: 'void *',
  });
  const JOB_LIMITS = koffi.struct('CC_JOB_LIMITS', {
    processTime: 'int64_t',
    jobTime: 'int64_t',
    flags: 'uint32_t',
    minWorkingSet: 'size_t',
    maxWorkingSet: 'size_t',
    processes: 'uint32_t',
    affinity: 'size_t',
    priority: 'uint32_t',
    scheduling: 'uint32_t',
    io: koffi.array('uint64_t', 6),
    processMemory: 'size_t',
    jobMemory: 'size_t',
    peakProcess: 'size_t',
    peakJob: 'size_t',
  });

  return {
    koffi,
    STARTUPINFO,
    STARTUPINFOEX,
    SID_AND_ATTRIBUTES,
    SECURITY_CAPABILITIES,
    JOB_LIMITS,
    OBJECT_ATTRIBUTES,
    CreateSymbolicLink: ntdll.func(
      'int32_t __stdcall NtCreateSymbolicLinkObject(_Out_ void **link, uint32_t access, CC_OBJECT *object, CC_UNICODE *target)',
    ),
    GetLastError: kernel32.func('uint32_t __stdcall GetLastError()'),
    LocalFree: kernel32.func('void * __stdcall LocalFree(void *p)'),
    CloseHandle: kernel32.func('bool __stdcall CloseHandle(void *h)'),
    GetStdHandle: kernel32.func('void * __stdcall GetStdHandle(int32_t n)'),
    SetHandleInformation: kernel32.func(
      'bool __stdcall SetHandleInformation(void *h, uint32_t mask, uint32_t flags)',
    ),
    OpenProcess: kernel32.func(
      'void * __stdcall OpenProcess(uint32_t access, bool inherit, uint32_t pid)',
    ),
    GetProcessTimes: kernel32.func(
      'bool __stdcall GetProcessTimes(void *h, _Out_ uint64_t *created, _Out_ uint64_t *exited, _Out_ uint64_t *kernel, _Out_ uint64_t *user)',
    ),
    WaitForSingleObject: kernel32.func(
      'uint32_t __stdcall WaitForSingleObject(void *h, uint32_t ms)',
    ),
    GetExitCodeProcess: kernel32.func(
      'bool __stdcall GetExitCodeProcess(void *h, _Out_ uint32_t *code)',
    ),
    ResumeThread: kernel32.func('uint32_t __stdcall ResumeThread(void *h)'),
    TerminateProcess: kernel32.func('bool __stdcall TerminateProcess(void *h, uint32_t code)'),
    DefineDosDevice: kernel32.func(
      'bool __stdcall DefineDosDeviceW(uint32_t flags, const char16_t *name, const char16_t *target)',
    ),
    CreateJobObject: kernel32.func('void * __stdcall CreateJobObjectW(void *sa, void *name)'),
    SetInformationJobObject: kernel32.func(
      'bool __stdcall SetInformationJobObject(void *job, int32_t what, void *info, uint32_t size)',
    ),
    AssignProcessToJobObject: kernel32.func(
      'bool __stdcall AssignProcessToJobObject(void *job, void *process)',
    ),
    InitializeAttributes: kernel32.func(
      'bool __stdcall InitializeProcThreadAttributeList(void *list, uint32_t count, uint32_t flags, _Inout_ size_t *size)',
    ),
    UpdateAttribute: kernel32.func(
      'bool __stdcall UpdateProcThreadAttribute(void *list, uint32_t flags, size_t attribute, void *value, size_t size, void *previous, void *returned)',
    ),
    CreateProcess: kernel32.func(
      'bool __stdcall CreateProcessW(void *app, void *command, void *pa, void *ta, bool inherit, uint32_t flags, void *env, const char16_t *cwd, void *startup, _Out_ CC_PROCESS *out)',
    ),
    CreateProcessWithLogon: advapi32.func(
      'bool __stdcall CreateProcessWithLogonW(const char16_t *user, const char16_t *domain, const char16_t *password, uint32_t logon, void *app, void *command, uint32_t flags, void *env, const char16_t *cwd, void *startup, _Out_ CC_PROCESS *out)',
    ),
    CreateFile: kernel32.func(
      'void * __stdcall CreateFileW(const char16_t *name, uint32_t access, uint32_t share, void *sa, uint32_t how, uint32_t flags, void *template)',
    ),
    SetKernelObjectSecurity: advapi32.func(
      'bool __stdcall SetKernelObjectSecurity(void *h, uint32_t info, void *sd)',
    ),
    GetCurrentProcess: kernel32.func('void * __stdcall GetCurrentProcess()'),
    OpenProcessToken: advapi32.func(
      'bool __stdcall OpenProcessToken(void *process, uint32_t access, _Out_ void **token)',
    ),
    GetTokenInformation: advapi32.func(
      'bool __stdcall GetTokenInformation(void *token, int32_t what, void *out, uint32_t size, _Out_ uint32_t *needed)',
    ),
    StringToSid: advapi32.func(
      'bool __stdcall ConvertStringSidToSidW(const char16_t *text, _Out_ void **sid)',
    ),
    SidToString: advapi32.func(
      'bool __stdcall ConvertSidToStringSidW(void *sid, _Out_ void **text)',
    ),
    GetNamedSecurityInfo: advapi32.func(
      'uint32_t __stdcall GetNamedSecurityInfoW(const char16_t *name, int32_t type, uint32_t info, void *owner, void *group, void *dacl, void *sacl, _Out_ void **descriptor)',
    ),
    DescriptorToString: advapi32.func(
      'bool __stdcall ConvertSecurityDescriptorToStringSecurityDescriptorW(void *sd, uint32_t revision, uint32_t info, _Out_ void **text, void *length)',
    ),
    StringToDescriptor: advapi32.func(
      'bool __stdcall ConvertStringSecurityDescriptorToSecurityDescriptorW(const char16_t *text, uint32_t revision, _Out_ void **sd, void *size)',
    ),
    CreateAppContainerProfile: userenv.func(
      'int32_t __stdcall CreateAppContainerProfile(const char16_t *name, const char16_t *display, const char16_t *description, void *capabilities, uint32_t count, _Out_ void **sid)',
    ),
    DeriveAppContainerSid: userenv.func(
      'int32_t __stdcall DeriveAppContainerSidFromAppContainerName(const char16_t *name, _Out_ void **sid)',
    ),
    DeleteAppContainerProfile: userenv.func(
      'int32_t __stdcall DeleteAppContainerProfile(const char16_t *name)',
    ),
    GetProcessWindowStation: user32.func('void * __stdcall GetProcessWindowStation()'),
    GetThreadDesktop: user32.func('void * __stdcall GetThreadDesktop(uint32_t thread)'),
    GetCurrentThreadId: kernel32.func('uint32_t __stdcall GetCurrentThreadId()'),
    GetUserObjectInformation: user32.func(
      'bool __stdcall GetUserObjectInformationW(void *h, int32_t what, void *out, uint32_t size, void *needed)',
    ),
    GetUserObjectSecurity: user32.func(
      'bool __stdcall GetUserObjectSecurity(void *h, _Inout_ uint32_t *info, void *sd, uint32_t size, _Out_ uint32_t *needed)',
    ),
    SetUserObjectSecurity: user32.func(
      'bool __stdcall SetUserObjectSecurity(void *h, _Inout_ uint32_t *info, void *sd)',
    ),
  };
}

let loaded: ReturnType<typeof load> | null = null;
export const api = () => (loaded ??= load());

/** throws with the system's error code when a call failed */
export function check(ok: unknown, what: string): void {
  if (!ok) throw new Error(`${what}: Windows error ${api().GetLastError()}`);
}

export const wide = (s: string) => Buffer.from(`${s}\0`, 'utf16le');

function takeString(ptr: Ptr): string {
  const a = api();
  const text = a.koffi.decode.string16(ptr as bigint) as string;
  a.LocalFree(ptr);
  return text;
}

/** When a process of this machine started (epoch ms); null when that cannot be told. */
export function processStarted(pid: number): number | null {
  const a = api();
  const h = a.OpenProcess(0x1000, false, pid) as Ptr; // PROCESS_QUERY_LIMITED_INFORMATION
  if (!h) return null;
  try {
    const created: (bigint | number)[] = [0];
    if (!a.GetProcessTimes(h, created, [0], [0], [0])) return null;
    // 100 ns since 1601
    return Number(BigInt(created[0]!) / 10_000n) - 11_644_473_600_000;
  } finally {
    a.CloseHandle(h);
  }
}

/** A file's or directory's access list as text (SDDL). */
export function fileAccess(file: string): string {
  const a = api();
  const sd: Ptr[] = [null];
  const err = a.GetNamedSecurityInfo(
    file,
    SE_FILE_OBJECT,
    DACL_SECURITY_INFORMATION,
    null,
    null,
    null,
    null,
    sd,
  ) as number;
  if (err) throw new Error(`cannot read the access list of ${file}: Windows error ${err}`);
  try {
    return describe(sd[0]!);
  } finally {
    a.LocalFree(sd[0]);
  }
}

function describe(sd: Ptr | Buffer): string {
  const a = api();
  const text: Ptr[] = [null];
  check(a.DescriptorToString(sd, 1, DACL_SECURITY_INFORMATION, text, null), 'access list');
  return takeString(text[0]!);
}

/** The AppContainer `name`, registered for this user (no administrator needed); its SID. */
export function createContainer(name: string): void {
  const sid: Ptr[] = [null];
  const hr = api().CreateAppContainerProfile(name, name, name, null, 0, sid) as number;
  if (hr) throw new Error(`cannot make an AppContainer: ${(hr >>> 0).toString(16)}`);
}

/** Its registration and folder go; also when it is not there. */
export function deleteContainer(name: string): void {
  api().DeleteAppContainerProfile(name);
}

export function containerSid(name: string): { ptr: Ptr; text: string } {
  const a = api();
  const sid: Ptr[] = [null];
  const hr = a.DeriveAppContainerSid(name, sid) as number;
  if (hr) throw new Error(`no SID for the AppContainer: ${(hr >>> 0).toString(16)}`);
  const text: Ptr[] = [null];
  check(a.SidToString(sid[0], text), 'SID');
  return { ptr: sid[0]!, text: takeString(text[0]!) };
}

/** The SID of the user this process runs as. */
export function userSid(): string {
  const a = api();
  const token: Ptr[] = [null];
  check(a.OpenProcessToken(a.GetCurrentProcess(), 8, token), 'token'); // TOKEN_QUERY
  try {
    const user = a.koffi.alloc('uint8_t', 256);
    check(a.GetTokenInformation(token[0], 1, user, 256, [0]), 'token user');
    const text: Ptr[] = [null];
    check(a.SidToString(a.koffi.decode(user, 'void *') as Ptr, text), 'SID');
    return takeString(text[0]!);
  } finally {
    a.CloseHandle(token[0]);
  }
}

/**
 * A drive letter for this logon session only. Never another name: Windows keeps only letters to the
 * session, anything else (`pipe`) is changed for the whole computer.
 */
export function defineDevice(name: string, target: string): void {
  if (!/^[A-Z]:$/.test(name)) throw new Error(`not a drive letter: ${name}`);
  check(api().DefineDosDevice(1, name, target), `cannot map ${name}`); // DDD_RAW_TARGET_PATH
}

const unicode = (text: string) => ({ length: text.length * 2, max: text.length * 2 + 2, text });

/**
 * `\\.\pipe\` of this logon session is where an AppContainer may make pipes: Node makes one for every
 * child process, under a name Windows refuses there. The link is made in the session's own directory,
 * by its full path, never through DefineDosDevice: that changes the whole computer's. It goes with
 * this process.
 */
export function openPipes(): void {
  const a = api();
  const token: Ptr[] = [null];
  check(a.OpenProcessToken(a.GetCurrentProcess(), 8, token), 'token');
  const info = Buffer.alloc(56); // TOKEN_STATISTICS: the token's id, then the logon session's
  try {
    check(a.GetTokenInformation(token[0], 10, info, info.length, [0]), 'logon session');
  } finally {
    a.CloseHandle(token[0]);
  }
  const hex = (n: number) => n.toString(16).padStart(8, '0');
  const session = `${hex(info.readUInt32LE(12))}-${hex(info.readUInt32LE(8))}`;
  // 3e7, 3e5, 3e4: the system's own sessions; theirs are not a run's
  if (info.readUInt32LE(12) === 0 && info.readUInt32LE(8) < 0x1000)
    throw new Error('not in a logon session of its own');
  const sd: Ptr[] = [null];
  // everyone, and every AppContainer (AC), may follow it
  check(
    a.StringToDescriptor(`D:(A;;1;;;WD)(A;;1;;;AC)(A;;GA;;;${userSid()})`, 1, sd, null),
    'pipes',
  );
  const status = a.CreateSymbolicLink(
    [null],
    0xf0001,
    {
      length: a.koffi.sizeof(a.OBJECT_ATTRIBUTES),
      root: null,
      name: unicode(`\\Sessions\\0\\DosDevices\\${session}\\pipe`),
      attributes: 0x40, // case-insensitive
      descriptor: sd[0],
      quality: null,
    },
    unicode('\\Device\\NamedPipe\\LOCAL'),
  ) as number;
  a.LocalFree(sd[0]);
  if (status) throw new Error(`cannot open pipes to the run: ${(status >>> 0).toString(16)}`);
}

/** Lets the runs that carry this capability, and no other AppContainer, open a pipe of this process. */
export function openPipeTo(pipe: string, sid: string): void {
  const a = api();
  const h = a.CreateFile(pipe, 0x60000, 3, null, 3, 0, null) as Ptr; // READ_CONTROL | WRITE_DAC
  check(h && BigInt.asIntN(64, h) !== -1n, `cannot open ${pipe}`); // INVALID_HANDLE_VALUE
  const sd: Ptr[] = [null];
  try {
    check(
      a.StringToDescriptor(`D:P(A;;GA;;;SY)(A;;GA;;;${userSid()})(A;;GRGW;;;${sid})`, 1, sd, null),
      'pipe access',
    );
    check(a.SetKernelObjectSecurity(h, DACL_SECURITY_INFORMATION, sd[0]), 'pipe access');
  } finally {
    if (sd[0]) a.LocalFree(sd[0]);
    a.CloseHandle(h);
  }
}

/**
 * Lets the user's other logon sessions and apps use the window station and desktop this process has.
 * The signed-in user's own (WinSta0) already lets them in and is left alone; a service's, a scheduled
 * task's or an SSH session's does not, and a program that loads user32 would not start there. Always
 * the same two entries, written together: runs that start at once write the same, and a long-lived
 * service's list does not grow with every run.
 */
export function openDesktop(): void {
  const a = api();
  const station = a.GetProcessWindowStation() as Ptr;
  const name = Buffer.alloc(512);
  if (a.GetUserObjectInformation(station, 2, name, name.length, null))
    if (name.toString('utf16le').split('\0')[0]!.toLowerCase() === 'winsta0') return;
  for (const h of [station, a.GetThreadDesktop(a.GetCurrentThreadId()) as Ptr]) {
    const info = [DACL_SECURITY_INFORMATION];
    const sd = Buffer.alloc(16 * 1024);
    check(a.GetUserObjectSecurity(h, info, sd, sd.length, [0]), 'desktop access');
    const had = describe(sd);
    // AC: every AppContainer
    const more = [userSid(), 'AC']
      .filter((s) => !had.includes(`;;;${s})`))
      .map((s) => `(A;;GA;;;${s})`);
    if (!more.length) continue;
    const next: Ptr[] = [null];
    check(a.StringToDescriptor(had + more.join(''), 1, next, null), 'desktop access');
    check(a.SetUserObjectSecurity(h, info, next[0]), 'desktop access');
    a.LocalFree(next[0]);
  }
}

/**
 * A job whose processes all end when its last handle closes, that is with the process holding it.
 * `apart`: they are a run's, which the user's clipboard, display and session settings are not.
 */
export function createJob(
  limits: { memoryBytes: number; processes: number } | null = null,
  apart = false,
): Ptr {
  const a = api();
  const job = a.CreateJobObject(null, null) as Ptr;
  check(job, 'job');
  const size = a.koffi.sizeof(a.JOB_LIMITS);
  const info = a.koffi.alloc(a.JOB_LIMITS, 1);
  a.koffi.encode(info, a.JOB_LIMITS, {
    processTime: 0,
    jobTime: 0,
    // KILL_ON_JOB_CLOSE, DIE_ON_UNHANDLED_EXCEPTION; with limits also ACTIVE_PROCESS, JOB_MEMORY
    flags: 0x2400 | (limits ? 0x208 : 0),
    minWorkingSet: 0,
    maxWorkingSet: 0,
    processes: limits?.processes ?? 0,
    affinity: 0,
    priority: 0,
    scheduling: 0,
    io: [0, 0, 0, 0, 0, 0],
    processMemory: 0,
    jobMemory: limits?.memoryBytes ?? 0,
    peakProcess: 0,
    peakJob: 0,
  });
  check(a.SetInformationJobObject(job, 9, info, size), 'job limits');
  if (apart) {
    const ui = Buffer.alloc(4);
    ui.writeUInt32LE(0xde);
    check(a.SetInformationJobObject(job, 4, ui, ui.length), 'job limits');
  }
  return job;
}

export const assign = (job: Ptr, process: Ptr) =>
  check(api().AssignProcessToJobObject(job, process), 'job');

/** One argument as the C runtime reads a command line. */
export function quoteArg(s: string): string {
  if (s && !/[\s"]/.test(s)) return s;
  return `"${s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

/** An environment as CreateProcess takes it. */
export const envBlock = (env: Record<string, string>) =>
  Buffer.from(
    `${Object.keys(env)
      .sort((x, y) => (x.toUpperCase() < y.toUpperCase() ? -1 : 1))
      .map((k) => `${k}=${env[k]}\0`)
      .join('')}\0`,
    'utf16le',
  );

export interface Started {
  process: Ptr;
  thread: Ptr;
}

const startup = (handles: Ptr[]) => ({
  reserved: null,
  desktop: null,
  title: null,
  x: 0,
  y: 0,
  width: 0,
  height: 0,
  columns: 0,
  rows: 0,
  fill: 0,
  flags: STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW,
  show: 0, // hidden
  reserved2Size: 0,
  reserved2: null,
  stdin: handles[0]!,
  stdout: handles[1]!,
  stderr: handles[2]!,
});

/** this process's own stdin, stdout and stderr, ready to be handed to one it starts */
function stdio(): Ptr[] {
  const a = api();
  return [-10, -11, -12].map((n) => {
    const h = a.GetStdHandle(n) as Ptr;
    a.SetHandleInformation(h, 1, 1);
    return h;
  });
}

export interface StartOptions {
  argv: string[];
  cwd: string;
  env: Record<string, string>;
}

/**
 * Starts a program as the same user in a logon session of its own, suspended: names it defines
 * (drives) are nobody else's. The account given is for the network only and is never used.
 */
export function startInOwnSession(o: StartOptions): Started {
  const a = api();
  const si = a.koffi.alloc(a.STARTUPINFO, 1);
  a.koffi.encode(si, a.STARTUPINFO, { cb: a.koffi.sizeof(a.STARTUPINFO), ...startup(stdio()) });
  const out = {} as Started;
  check(
    a.CreateProcessWithLogon(
      'cloudcraft-run',
      'none',
      'none',
      2, // LOGON_NETCREDENTIALS_ONLY
      null,
      wide(o.argv.map(quoteArg).join(' ')),
      0x404, // CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT
      envBlock(o.env),
      o.cwd,
      si,
      out,
    ),
    'cannot open a logon session for the run',
  );
  return out;
}

/** Starts a program inside `job`, and in the AppContainer when one is given. */
export function startInJob(
  o: StartOptions,
  job: Ptr,
  container?: { sid: Ptr; capabilities: string[] },
): Started {
  const a = api();
  const { koffi } = a;
  const handles = stdio();
  const count = container ? 3 : 2;
  const size: (number | bigint)[] = [0];
  a.InitializeAttributes(null, count, 0, size);
  const list = koffi.alloc('uint8_t', Number(size[0]));
  check(a.InitializeAttributes(list, count, 0, size), 'process attributes');
  const attribute = (id: number, value: unknown, bytes: number) =>
    check(a.UpdateAttribute(list, 0, id, value, bytes, null, null), 'process attributes');

  const jobs = koffi.alloc('void *', 1);
  koffi.encode(jobs, 'void *', job);
  attribute(0x2000d, jobs, 8); // PROC_THREAD_ATTRIBUTE_JOB_LIST
  // nothing but its own stdio reaches the run
  const own = [...new Set(handles.filter((h) => h))];
  const given = koffi.alloc('void *', Math.max(own.length, 1));
  own.forEach((h, i) => koffi.encode(given, i * 8, 'void *', h));
  attribute(0x20002, given, own.length * 8); // PROC_THREAD_ATTRIBUTE_HANDLE_LIST
  if (container) {
    const n = container.capabilities.length;
    const caps = n ? koffi.alloc(a.SID_AND_ATTRIBUTES, n) : null;
    container.capabilities.forEach((text, i) => {
      const sid: Ptr[] = [null];
      check(a.StringToSid(text, sid), 'capability');
      koffi.encode(caps, i * koffi.sizeof(a.SID_AND_ATTRIBUTES), a.SID_AND_ATTRIBUTES, {
        sid: sid[0]!,
        attributes: 4, // SE_GROUP_ENABLED
      });
    });
    const sc = koffi.alloc(a.SECURITY_CAPABILITIES, 1);
    koffi.encode(sc, a.SECURITY_CAPABILITIES, {
      sid: container.sid,
      capabilities: caps,
      count: n,
      reserved: 0,
    });
    attribute(0x20009, sc, koffi.sizeof(a.SECURITY_CAPABILITIES)); // ..._SECURITY_CAPABILITIES
  }

  const si = koffi.alloc(a.STARTUPINFOEX, 1);
  koffi.encode(si, a.STARTUPINFOEX, {
    info: { cb: koffi.sizeof(a.STARTUPINFOEX), ...startup(handles) },
    attributes: list,
  });
  const out = {} as Started;
  check(
    a.CreateProcess(
      null,
      wide(o.argv.map(quoteArg).join(' ')),
      null,
      null,
      true,
      0x80400, // EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT
      envBlock(o.env),
      o.cwd,
      si,
      out,
    ),
    `cannot start ${o.argv[0]}`,
  );
  return out;
}

export const resume = (s: Started) => void api().ResumeThread(s.thread);
export const terminate = (s: Started) => void api().TerminateProcess(s.process, 1);

/** Waits for a program (nothing else runs in this process meanwhile); its exit code. */
export function waitFor(s: Started): number {
  const a = api();
  a.WaitForSingleObject(s.process, 0xffffffff);
  const code = [0];
  check(a.GetExitCodeProcess(s.process, code), 'exit code');
  return code[0]!;
}
