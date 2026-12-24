// Windows x64 runtime. Compiled once by maintainers, no CRT and no interpreter.
typedef long long I;
typedef unsigned long long U;
typedef unsigned int N;
typedef unsigned short W;
typedef void *H;
#define API __declspec(dllimport)
API H GetProcessHeap(void);
API H HeapAlloc(H, N, U);
API int HeapFree(H, N, H);
API H GetStdHandle(N);
API int WriteFile(H, const void *, N, N *, H);
API int ReadFile(H, void *, N, N *, H);
API H CreateFileW(const W *, N, N, H, N, N, H);
API N GetFileSize(H, N *);
API int CloseHandle(H);
API int MultiByteToWideChar(N, N, const char *, int, W *, int);
API int WideCharToMultiByte(N, N, W *, int, char *, int, H, H);
API W *GetCommandLineW(void);
API W **CommandLineToArgvW(W *, int *);
API H LocalFree(H);
API int SetConsoleOutputCP(N);
API __declspec(noreturn) void ExitProcess(N);
API N GetEnvironmentVariableW(const W *, W *, N);
typedef struct Obj Obj;
typedef struct {
  union {
    I i;
    Obj *p;
  };
  I t;
} V;
enum { EMPTY, INT, BOOL, STR, LIST, MAP, UNIT };
struct Obj {
  Obj *next, *gray;
  int mark, shared, n, cap;
  I count;
  int *offset;
  union {
    char *s;
    V *a;
  };
  int type;
};
typedef struct {
  Obj *all, *gray;
  I used, limit, rounds, freed, objects, peak;
  V args;
  const char *location; // Literal in the read-only code image.
  int fp, sp, depth, base[1024], size[1024];
  V stack[262144];
} State;
static State *g;
static int len(const char *s) {
  int n = 0;
  while (s[n])
    n++;
  return n;
}
static void emit(N h, const char *s, int n) {
  N done;
  while (n > 0 && WriteFile(GetStdHandle(h), s, n, &done, 0) && done) {
    s += done;
    n -= done;
  }
}
static __declspec(noreturn) void die(const char *s) {
  emit(-12, "契墨  ", 8);
  if (g && g->location) {
    emit(-12, g->location, len(g->location));
    emit(-12, "  ", 2);
  }
  emit(-12, s, len(s));
  emit(-12, "\n", 1);
  ExitProcess(1);
}
static void need(int v, const char *s) {
  if (!v)
    die(s);
}
static H alloc(I n) {
  need(n > 0 && g->used + n < 536870912, "内存上限");
  H b = HeapAlloc(GetProcessHeap(), 8, n);
  need(b != 0, "分配失败");
  g->used += n;
  if (g->used > g->peak)
    g->peak = g->used;
  return b;
}
static void drop(H b, I n) {
  if (b) {
    HeapFree(GetProcessHeap(), 0, b);
    g->used -= n;
  }
}
static void copy(char *dst, const char *s, I n) {
  for (I j = 0; j < n; j++)
    dst[j] = s[j];
}
static int cmp(Obj *a, Obj *b) {
  int n = a->n < b->n ? a->n : b->n;
  for (int j = 0; j < n; j++) {
    int d = (unsigned char)a->s[j] - (unsigned char)b->s[j];
    if (d)
      return d;
  }
  return a->n - b->n;
}
// Precise non-moving mark/sweep. Collection happens only at generated
// safepoints. No native temporary is live at a safepoint. Roots are tagged
// shadow-stack slots.
static void gray(V x) {
  if (x.t < STR || x.p->mark)
    return;
  x.p->mark = 1;
  x.p->gray = g->gray;
  g->gray = x.p;
}
static void collect(void) {
  gray(g->args);
  for (int j = 0; j < g->sp; j++)
    gray(g->stack[j]);
  while (g->gray) {
    Obj *p = g->gray;
    g->gray = p->gray;
    if (p->type != STR)
      for (int j = 0; j < p->n; j++)
        gray(p->a[j]);
  }
  Obj **link = &g->all;
  while (*link) {
    Obj *p = *link;
    if (p->mark) {
      p->mark = 0;
      link = &p->next;
      continue;
    }
    *link = p->next;
    drop(p->offset, (p->count + 1) * 4);
    drop(p->s, p->type == STR ? p->cap + 1 : p->cap * (I)sizeof(V));
    drop(p, sizeof(Obj));
    g->objects--;
    g->freed++;
  }
  g->rounds++;
  g->limit = g->used * 2 + 524288;
  if (g->limit > 300000000)
    g->limit = g->used + 524288;
}
void q_safe(void) {
  if (g->used >= g->limit)
    collect();
}
static V num(I n) {
  V v = {.i = n, .t = INT};
  return v;
}
static V flag(I n) {
  V v = {.i = !!n, .t = BOOL};
  return v;
}
static V obj(int kind, int cap) {
  Obj *p = alloc(sizeof(Obj));
  p->type = kind;
  p->next = g->all;
  g->all = p;
  g->objects++;
  p->cap = cap;
  p->count = -1;
  p->s = alloc(kind == STR ? cap + 1 : (cap ? cap : 1) * (I)sizeof(V));
  V v = {.p = p, .t = kind};
  return v;
}
static V string(const char *s, int n) {
  V v = obj(STR, n);
  v.p->n = n;
  if (s)
    copy(v.p->s, s, n);
  return v;
}
static V str(const char *s) { return string(s, len(s)); }
static V list(void) { return obj(LIST, 4); }
static Obj *text(V v) {
  need(v.t == STR, "需要文本");
  return v.p;
}
static V pair(V a, V b);
static void append(V v, V a) {
  need(v.t == LIST || v.t == MAP || v.t == UNIT, "需要容器");
  Obj *p = v.p;
  if (p->n == p->cap) {
    int n = p->cap * 2;
    V *b = alloc(n * sizeof(V));
    copy((char *)b, p->s, p->n * sizeof(V));
    drop(p->a, p->cap * sizeof(V));
    p->cap = n;
    p->a = b;
  }
  p->a[p->n++] = a;
  if (a.t >= STR)
    a.p->shared = 1;
}
static V pair(V a, V b) {
  V r = list();
  append(r, a);
  append(r, b);
  return r;
}
static void push(V x) {
  need(g->sp < 262144, "值栈过深");
  g->stack[g->sp++] = x;
}
static V pop(void) {
  need(g->sp > 0, "空栈");
  return g->stack[--g->sp];
}
static V *slot(int n) {
  need(n >= 0 && n < g->size[g->depth], "局部地址无效");
  return g->stack + g->fp + n;
}
static void unique(V *v) {
  need(v->t == LIST || v->t == MAP, "只可改列表或字典");
  if (v->p->shared) {
    V c = obj(v->t, v->p->cap);
    for (int j = 0; j < v->p->n; j++)
      append(c, v->p->a[j]);
    *v = c;
  }
}
void q_enter(int argc, int n) {
  need(argc >= 0 && n >= argc && g->sp >= argc && n < 8192 && g->depth < 1000 &&
           g->sp + n < 262144,
       "调用过深");
  g->base[g->depth++] = g->fp;
  g->size[g->depth] = n;
  g->fp = g->sp - argc;
  for (int j = g->sp; j < g->fp + n; j++)
    g->stack[j] = (V){0};
  g->sp = g->fp + n;
  q_safe();
}
void q_leave(void) {
  V r = pop();
  need(g->depth > 0, "调用栈无效");
  g->sp = g->fp;
  g->fp = g->base[--g->depth];
  push(r);
}
void q_borrow(int i) { push(*slot(i)); }
void q_get(int i) {
  V v = *slot(i);
  if (v.t >= STR)
    v.p->shared = 1;
  push(v);
}
void q_set(int i) {
  V v = pop();
  *slot(i) = v;
}
void q_drop(void) { pop(); }
void q_int(I n) { push(num(n)); }
void q_bool(int n) { push(flag(n)); }
void q_lit(const char *s) { push(str(s)); }
void q_loc(const char *s) { g->location = s; }
int q_truth(void) {
  V v = pop();
  need(v.t == BOOL, "条件须为布尔");
  return v.i != 0;
}
void q_assert(const char *s) {
  if (!q_truth())
    die(s);
}
void q_array(int n) {
  need(n >= 0 && n <= g->sp, "列表长度无效");
  V a = list();
  g->sp -= n;
  for (int j = 0; j < n; j++)
    append(a, g->stack[g->sp + j]);
  push(a);
}
void q_additem(int n) {
  V a = pop();
  V *v = slot(n);
  unique(v);
  append(*v, a);
  push((V){0});
}
void q_put(int n) {
  V a = pop();
  I ix = pop().i;
  V *v = slot(n);
  unique(v);
  need(ix >= 0 && ix < v->p->n, "下标越界");
  v->p->a[ix] = a;
  if (a.t >= STR)
    a.p->shared = 1;
  push((V){0});
}
static void chars(Obj *p) {
  if (p->count >= 0)
    return;
  int n = 0;
  for (int j = 0; j < p->n; j++)
    if ((p->s[j] & 192) != 128)
      n++;
  p->count = n;
  if (n == p->n)
    return;
  p->offset = alloc((n + 1) * 4);
  int k = 0;
  for (int j = 0; j < p->n; j++)
    if ((p->s[j] & 192) != 128)
      p->offset[k++] = j;
  p->offset[k] = p->n;
}
static V slice(V v, I start, I size) {
  Obj *p = text(v);
  chars(p);
  need(start >= 0 && size >= 0 && start <= p->count && size <= p->count - start,
       "截取越界");
  int a = p->offset ? p->offset[start] : start,
      b = p->offset ? p->offset[start + size] : start + size;
  return string(p->s + a, b - a);
}
static V at(V a, I n) {
  if (a.t == STR)
    return slice(a, n, 1);
  need(a.t >= LIST && n >= 0 && n < a.p->n, "下标越界 [E110]");
  return a.p->a[n];
}
void q_at(void) {
  I n = pop().i;
  V a = pop();
  push(at(a, n));
}
void q_field(int n) { push(at(pop(), n)); }
void q_size(void) {
  V a = pop();
  need(a.t >= STR, "长度类型无效");
  if (a.t == STR) {
    chars(a.p);
    push(num(a.p->count));
  } else
    push(num(a.t == MAP ? a.p->n / 2 : a.p->n));
}
static V cat(V x, V y) {
  Obj *a = text(x), *b = text(y);
  V r = string(0, a->n + b->n);
  copy(r.p->s, a->s, a->n);
  copy(r.p->s + a->n, b->s, b->n);
  return r;
}
void q_extend(int id) {
  V *ref = slot(id);
  V y = pop();
  Obj *a = text(*ref), *b = text(y);
  if (a->shared) {
    *ref = cat(*ref, y);
    return;
  }
  if (a->n + b->n > a->cap) {
    int cap = a->n + b->n + a->n / 2 + 32;
    char *x = alloc(cap + 1);
    copy(x, a->s, a->n);
    drop(a->s, a->cap + 1);
    a->cap = cap;
    a->s = x;
  }
  drop(a->offset, (a->count + 1) * 4);
  a->count = -1;
  a->offset = 0;
  copy(a->s + a->n, b->s, b->n);
  a->n += b->n;
  a->s[a->n] = 0;
}
static V repr(V x) {
  if (x.t == STR)
    return x;
  if (x.t == BOOL)
    return str(x.i ? "真" : "假");
  if (x.t == EMPTY)
    return str("空");
  if (x.t == UNIT)
    return cat(repr(at(x, 0)), at(x, 1));
  if (x.t >= LIST) {
    V s = str("[");
    for (int i = 0; i < x.p->n; i++) {
      if (i)
        s = cat(s, str(" "));
      s = cat(s, repr(at(x, i)));
    }
    return cat(s, str("]"));
  }
  char z[32];
  int n = 32;
  U k = x.i < 0 ? 0 - (U)x.i : (U)x.i;
  do {
    z[--n] = '0' + k % 10;
    k /= 10;
  } while (k);
  if (x.i < 0)
    z[--n] = '-';
  return string(z + n, 32 - n);
}
static int parse(V v, I *out) {
  Obj *p = text(v);
  int neg = p->s[0] == '-', i = neg || p->s[0] == '+';
  U n = 0;
  if (i >= p->n)
    return 0;
  for (; i < p->n; i++) {
    int d = p->s[i] - 48;
    if (d < 0 || d > 9 || n > (9223372036854775807ULL + neg - d) / 10)
      return 0;
    n = n * 10 + d;
  }
  *out = neg ? (I)(0 - n) : (I)n;
  return 1;
}
void q_unit(const char *s) {
  V v = pair(pop(), str(s));
  v.t = v.p->type = UNIT;
  push(v);
}
static V raw(V x) { return x.t == UNIT ? at(x, 0) : x; }
void q_binary(int op) {
  V b = pop(), a = pop(), r = {0};
  if (op == 0 && a.t == STR) {
    push(cat(a, b));
    return;
  }
  V u = a.t == UNIT ? a : b;
  a = raw(a);
  b = raw(b);
  I x = a.i, y = b.i, z = 0;
  if (op >= 5 && op <= 10) {
    int d = a.t == STR ? cmp(text(a), text(b)) : x < y ? -1 : x > y;
    push(flag(op == 5   ? d == 0
              : op == 6 ? d != 0
              : op == 7 ? d < 0
              : op == 8 ? d > 0
              : op == 9 ? d <= 0
                        : d >= 0));
    return;
  }
  need(a.t == INT && b.t == INT, "需要整数");
  int ov = 0;
  switch (op) {
  case 0:
    ov = __builtin_add_overflow(x, y, &z);
    break;
  case 1:
    ov = __builtin_sub_overflow(x, y, &z);
    break;
  case 2:
    ov = __builtin_mul_overflow(x, y, &z);
    break;
  case 3:
  case 4:
    need(y != 0, "除数为零 [E110]");
    if (y == -1 && x == (-9223372036854775807LL - 1)) {
      ov = op == 3;
      break;
    }
    z = op == 3 ? x / y : x % y;
    break;
  case 11:
    z = x & y;
    break;
  case 12:
    z = x | y;
    break;
  case 13:
    z = x ^ y;
    break;
  case 14:
  case 15:
    need(y >= 0 && y < 64, "移位越界");
    z = op == 14 ? (I)((U)x << y) : x >> y;
    break;
  default:
    die("运算无效");
  }
  need(!ov, "整数溢出 [E110]");
  r = num(z);
  push(r);
  if (u.t == UNIT)
    q_unit(text(at(u, 1))->s);
}
void q_not(void) { push(flag(!q_truth())); }
void q_out(int n) {
  need(n >= 0 && n <= g->sp, "输出参数");
  g->sp -= n;
  for (int j = 0; j < n; j++) {
    V t = repr(g->stack[g->sp + j]);
    if (j)
      emit(-11, " ", 1);
    emit(-11, t.p->s, t.p->n);
  }
  emit(-11, "\n", 1);
  push((V){0});
}
static V utf8(W *s) {
  int n = WideCharToMultiByte(65001, 0, s, -1, 0, 0, 0, 0);
  need(n > 0, "路径编码");
  V v = string(0, n - 1);
  WideCharToMultiByte(65001, 0, s, -1, v.p->s, n, 0, 0);
  return v;
}
static H openfile(V name, int mode) {
  Obj *p = text(name);
  I cap = 2 * (p->n + 1);
  W *w = alloc(cap);
  need(MultiByteToWideChar(65001, 8, p->s, -1, w, p->n + 1) > 0,
       "文件名编码错误");
  H f = CreateFileW(w, mode ? 0x40000000 : 0x80000000, 1, 0,
                    mode == 1   ? 1
                    : mode == 2 ? 2
                                : 3,
                    128, 0);
  drop(w, cap);
  return f;
}
static V readfile(V name) {
  H f = openfile(name, 0);
  if (f == (H)-1)
    return (V){0};
  N high = 0, n = GetFileSize(f, &high), done = 0;
  need(!high && n <= 67108864, "文件过大");
  V s = string(0, n);
  int ok = ReadFile(f, s.p->s, n, &done, 0);
  CloseHandle(f);
  if (!ok || done != n)
    return (V){0};
  if (n >= 3 && (unsigned char)s.p->s[0] == 239 &&
      (unsigned char)s.p->s[1] == 187 && (unsigned char)s.p->s[2] == 191)
    s = string(s.p->s + 3, n - 3);
  if (s.p->n)
    need(MultiByteToWideChar(65001, 8, s.p->s, s.p->n, 0, 0) > 0, "需要 UTF-8");
  return s;
}
static int savefile(V name, V data, int mode) {
  H f = openfile(name, mode);
  if (f == (H)-1)
    return 0;
  N done = 0;
  Obj *p = text(data);
  int ok = WriteFile(f, p->s, p->n, &done, 0);
  CloseHandle(f);
  return ok && done == p->n;
}
static int find(Obj *p, Obj *q, int pos) {
  for (int i = pos; i <= p->n - q->n; i++) {
    int k = 0;
    while (k < q->n && p->s[i + k] == q->s[k])
      k++;
    if (k == q->n)
      return i;
  }
  return -1;
}
static V split(V x, V y) {
  Obj *p = text(x), *q = text(y);
  V a = list();
  if (!q->n) {
    chars(p);
    for (int i = 0; i < p->count; i++)
      append(a, slice(x, i, 1));
    return a;
  }
  int start = 0;
  for (;;) {
    int j = find(p, q, start);
    if (j < 0) {
      append(a, string(p->s + start, p->n - start));
      break;
    }
    append(a, string(p->s + start, j - start));
    start = j + q->n;
  }
  return a;
}
static V join(V x, V y) {
  need(x.t == LIST, "拼接需要列表");
  Obj *p = x.p, *q = text(y);
  I n = 0;
  for (int i = 0; i < p->n; i++)
    n += text(p->a[i])->n + (i ? q->n : 0);
  need(n < 268435456, "拼接过长");
  V r = string(0, n);
  int at = 0;
  for (int i = 0; i < p->n; i++) {
    if (i) {
      copy(r.p->s + at, q->s, q->n);
      at += q->n;
    }
    Obj *b = text(p->a[i]);
    copy(r.p->s + at, b->s, b->n);
    at += b->n;
  }
  return r;
}
static int digit(int c) {
  if (c >= 48 && c <= 57)
    return c - 48;
  if (c >= 97)
    c -= 32;
  need(c >= 65 && c <= 70, "无效十六进制");
  return c - 55;
}
static V hex(V a, int enc) {
  Obj *p = text(a);
  int n = p->n;
  const char *h = "0123456789ABCDEF";
  need(enc || n % 2 == 0, "需要偶数位");
  V v = string(0, enc ? n * 2 : n / 2);
  if (enc) {
    for (int j = 0; j < n; j++) {
      unsigned char c = p->s[j];
      v.p->s[2 * j] = h[c >> 4];
      v.p->s[2 * j + 1] = h[c & 15];
    }
  } else
    for (int j = 0; j < n; j += 2)
      v.p->s[j / 2] = (digit(p->s[j]) << 4) + digit(p->s[j + 1]);
  return v;
}
static V map(void) { return obj(MAP, 8); }
static N hash(Obj *key) {
  N h = 2166136261U;
  for (int j = 0; j < key->n; j++) {
    h ^= (unsigned char)key->s[j];
    h *= 16777619U;
  }
  return h;
}
static int bucket(Obj *p, Obj *k) {
  int i = hash(k) & p->count;
  while (p->offset[i] && cmp(text(p->a[p->offset[i] - 1]), k))
    i = (i + 1) & p->count;
  return i;
}
static int key(V d, V k) {
  need(d.t == MAP, "需要字典");
  Obj *p = d.p;
  Obj *item = text(k);
  if (!p->offset || p->n >= p->count) {
    drop(p->offset, (p->count + 1) * 4);
    int n = 16;
    while (n <= p->n + 2)
      n *= 2;
    p->count = n - 1;
    p->offset = alloc(n * 4);
    for (int i = 0; i < p->n; i += 2)
      p->offset[bucket(p, text(p->a[i]))] = i + 1;
  }
  int v = p->offset[bucket(p, item)];
  return v ? v : -1;
}
static void put(V d, V k, V v) {
  int i = key(d, k);
  if (i >= 0) {
    d.p->a[i] = v;
    if (v.t >= STR)
      v.p->shared = 1;
  } else {
    int ix = bucket(d.p, text(k));
    append(d, k);
    append(d, v);
    d.p->offset[ix] = d.p->n - 1;
  }
}
void q_insert(int id) {
  V v = pop(), k = pop();
  V *d = slot(id);
  unique(d);
  put(*d, k, v);
  push((V){0});
}
static V ok(V v) { return pair(v, str("")); }
static V fail(const char *s) { return pair((V){0}, str(s)); }
static V csv(V s) {
  Obj *p = text(s);
  V rows = list(), row = list();
  int i = 0, cols = -1;
  while (i < p->n) {
    int quoted = p->s[i] == '"', end = 0, start = i;
    if (quoted) {
      i++;
      while (i < p->n) {
        if (p->s[i++] == '"') {
          if (i < p->n && p->s[i] == '"')
            i++;
          else {
            end = 1;
            break;
          }
        }
      }
      if (!end)
        return fail("未闭合的引号");
      V raw = string(p->s + start + 1, i - start - 2);
      append(row, join(split(raw, str("\"\"")), str("\"")));
    } else {
      while (i < p->n && p->s[i] != ',' && p->s[i] != '\r' && p->s[i] != '\n') {
        if (p->s[i] == '"')
          return fail("引号错误");
        i++;
      }
      append(row, string(p->s + start, i - start));
    }
    if (i < p->n && p->s[i] == ',') {
      i++;
      if (i < p->n)
        continue;
      append(row, str(""));
    }
    if (i < p->n && p->s[i] != '\r' && p->s[i] != '\n')
      return fail("分隔错误");
    if (i < p->n && p->s[i] == '\r')
      i++;
    if (i < p->n && p->s[i] == '\n')
      i++;
    if (cols >= 0 && row.p->n != cols)
      return fail("列数不一致");
    cols = row.p->n;
    append(rows, row);
    row = list();
  }
  return ok(rows);
}
static V table(V rows) {
  need(rows.t == LIST, "需要表");
  V out = list();
  for (int i = 0; i < rows.p->n; i++) {
    V row = at(rows, i), cols = list();
    need(row.t == LIST, "需要行");
    for (int j = 0; j < row.p->n; j++) {
      V cell = at(row, j);
      Obj *p = text(cell);
      int quote = 0;
      for (int k = 0; k < p->n; k++)
        if (p->s[k] == ',' || p->s[k] == '"' || p->s[k] == '\n' ||
            p->s[k] == '\r')
          quote = 1;
      if (quote)
        cell = cat(str("\""),
                   cat(join(split(cell, str("\"")), str("\"\"")), str("\"")));
      append(cols, cell);
    }
    append(out, join(cols, str(",")));
  }
  return ok(cat(join(out, str("\n")), str("\n")));
}
// Strict flat record decoder. Field names and primitive field types come from
// the compiler. Values are put in declaration order, independent of wire order.
typedef struct {
  const char *s;
  int n, i;
} Reader;
static int peek(Reader *r) {
  return r->i < r->n ? (unsigned char)r->s[r->i] : -1;
}
static int eat(Reader *r, int c) {
  if (peek(r) != c)
    return 0;
  r->i++;
  return 1;
}
static void space(Reader *r) {
  while (eat(r, 32) || eat(r, 9) || eat(r, 10) || eat(r, 13)) {
  }
}
static int word(Reader *r, const char *s) {
  while (*s)
    if (!eat(r, *s++))
      return 0;
  return 1;
}
static int esc4(Reader *r) {
  int x = 0;
  for (int j = 0; j < 4; j++) {
    int c = peek(r);
    if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') ||
          (c >= 'A' && c <= 'F')))
      return -1;
    x = 16 * x + digit(c);
    r->i++;
  }
  return x;
}
static V readstr(Reader *r) {
  V bad = {0};
  if (!eat(r, '"'))
    return bad;
  int j = r->i;
  while (j < r->n && r->s[j] != '"') {
    if (r->s[j] == '\\')
      j++;
    j++;
  }
  if (j >= r->n)
    return bad;
  V out = string(0, j - r->i);
  char *s = out.p->s;
  int k = 0;
  while (!eat(r, '"')) {
    int c = peek(r);
    if (c < 32)
      return bad;
    r->i++;
    if (c == '\\') {
      c = peek(r);
      r->i++;
      if (c == 'u') {
        int x = esc4(r);
        if (x < 0)
          return bad;
        W units[2];
        units[0] = x;
        int size = 1;
        if (x >= 0xd800 && x <= 0xdbff) {
          if (!word(r, "\\u"))
            return bad;
          int y = esc4(r);
          if (y < 0xdc00 || y > 0xdfff)
            return bad;
          units[1] = y;
          size++;
        } else if (x >= 0xdc00 && x <= 0xdfff)
          return bad;
        int len = WideCharToMultiByte(65001, 0, units, size, s + k,
                                      out.p->cap - k, 0, 0);
        if (!len)
          return bad;
        k += len;
        continue;
      }
      if (c == 'r')
        c = 13;
      else if (c == 'n')
        c = 10;
      else if (c == 'b')
        c = 8;
      else if (c == 'f')
        c = 12;
      else if (c == 't')
        c = 9;
      else if (c != '"' && c != '\\' && c != '/')
        return bad;
    }
    s[k++] = c;
  }
  out.p->n = k;
  s[k] = 0;
  return out;
}
static V decode(V data, V fields) {
  Obj *p = text(data);
  Reader r = {p->s, p->n, 0};
  V bag = map();
  space(&r);
  if (!eat(&r, '{'))
    return fail("需要对象");
  space(&r);
  if (!eat(&r, '}')) {
    for (;;) {
      space(&r);
      V name = readstr(&r);
      space(&r);
      if (!name.t || !eat(&r, ':'))
        return fail("字段格式错误");
      if (key(bag, name) >= 0)
        return fail("重复字段");
      space(&r);
      V value = {0};
      int c = peek(&r);
      if (c == '"')
        value = readstr(&r);
      else if (c == 't' && word(&r, "true"))
        value = flag(1);
      else if (c == 'f' && word(&r, "false"))
        value = flag(0);
      else if (c == '-' || (c >= 48 && c <= 57)) {
        int start = r.i;
        eat(&r, '-');
        if (!eat(&r, '0'))
          while (peek(&r) >= 48 && peek(&r) <= 57)
            r.i++;
        I x;
        if (parse(string(p->s + start, r.i - start), &x))
          value = num(x);
      }
      if (!value.t)
        return fail("无效字段值");
      put(bag, name, value);
      space(&r);
      if (eat(&r, '}'))
        break;
      if (!eat(&r, ','))
        return fail("缺少分隔符");
    }
  }
  space(&r);
  if (r.i != r.n)
    return fail("多余的输入");
  V row = list(), keys = split(fields, str("|"));
  if (keys.p->n * 2 != bag.p->n)
    return fail("字段数量不符");
  for (int i = 0; i < keys.p->n; i++) {
    V f = at(keys, i);
    int ix = key(bag, string(f.p->s + 1, f.p->n - 1));
    if (ix < 0)
      return fail("缺少字段");
    V x = at(bag, ix);
    if (x.t != f.p->s[0] - 48)
      return fail("字段类型错误");
    append(row, x);
  }
  return ok(row);
}
static V quoted(V x) {
  Obj *p = text(x);
  I n = 2;
  for (int i = 0; i < p->n; i++) {
    unsigned char c = p->s[i];
    n += c < 32 ? 6 : c == '"' || c == '\\' ? 2 : 1;
  }
  need(n < 268435456, "JSON 过大");
  V out = string(0, n);
  char *s = out.p->s;
  int k = 0;
  s[k++] = '"';
  const char *h = "0123456789abcdef";
  for (int i = 0; i < p->n; i++) {
    unsigned char c = p->s[i];
    if (c < 32) {
      s[k++] = '\\';
      s[k++] = 'u';
      s[k++] = '0';
      s[k++] = '0';
      s[k++] = h[c >> 4];
      s[k++] = h[c & 15];
    } else {
      if (c == '"' || c == '\\')
        s[k++] = '\\';
      s[k++] = c;
    }
  }
  s[k++] = '"';
  return out;
}
static V json(V x) {
  if (x.t == LIST) {
    V a = list();
    for (int j = 0; j < x.p->n; j++)
      append(a, json(at(x, j)));
    return cat(str("["), cat(join(a, str(",")), str("]")));
  }
  if (x.t == STR)
    return quoted(x);
  if (x.t == BOOL)
    return str(x.i ? "true" : "false");
  return repr(raw(x));
}
void q_builtin(int op, int n) {
  need(n >= 0 && n <= g->sp && n <= 8, "参数数目错误");
  g->sp -= n;
  V *v = g->stack + g->sp;
  V a = n > 0 ? v[0] : (V){0}, b = n > 1 ? v[1] : (V){0},
    c = n > 2 ? v[2] : (V){0}, r = {0};
  I z = 0;
  switch (op) {
  case 0:
    r = g->args;
    break;
  case 1:
    r = readfile(a);
    if (!r.t)
      die("读取失败");
    break;
  case 2:
    need(savefile(a, hex(b, 0), 1), "不能创建目标文件，请使用新路径");
    break;
  case 3:
    r = hex(a, 1);
    break;
  case 4:
    r = slice(a, b.i, c.i);
    break;
  case 5:
    r = repr(a);
    break;
  case 6:
    need(parse(a, &z), "整数格式错误");
    r = num(z);
    break;
  case 7:
    r = flag(parse(a, &z));
    break;
  case 8:
    r = split(a, b);
    break;
  case 9:
    r = join(a, b);
    break;
  case 10:
    r = flag(find(text(a), text(b), 0) >= 0);
    break;
  case 11:
    r = flag(find(text(a), text(b), 0) == 0);
    break;
  case 12:
    r = join(split(a, b), c);
    break;
  case 13: {
    Obj *p = text(a);
    int i = 0, j = p->n;
    while (i < j && (unsigned char)p->s[i] <= 32)
      i++;
    while (j > i && (unsigned char)p->s[j - 1] <= 32)
      j--;
    r = string(p->s + i, j - i);
    break;
  }
  case 14: {
    V s = join(split(a, str("\r\n")), str("\n"));
    r = split(s, str("\n"));
    if (!s.p->n || s.p->s[s.p->n - 1] == '\n')
      r.p->n--;
    break;
  }
  case 15:
    die(text(a)->s);
  case 16:
    r = map();
    break;
  case 17: {
    int i = key(a, b);
    r = i < 0 ? c : at(a, i);
    break;
  }
  case 18:
    r = raw(a);
    break;
  case 19:
    r = ok(a);
    break;
  case 20:
    r = fail(text(a)->s);
    break;
  case 21:
    r = parse(a, &z) ? ok(num(z)) : fail("整数格式错误");
    break;
  case 22:
    r = readfile(a);
    r = r.t ? ok(r) : fail("读取失败");
    break;
  case 23:
    r = savefile(a, b, 1) ? ok(flag(1)) : fail("不能创建文件");
    break;
  case 24:
    r = csv(a);
    break;
  case 25:
    r = table(a);
    break;
  case 26: {
    if (n == 1)
      r = json(a);
    else {
      V keys = split(b, str("|")), parts = list();
      for (int j = 0; j < keys.p->n; j++) {
        V f = at(keys, j);
        append(parts, cat(quoted(string(f.p->s + 1, f.p->n - 1)),
                          cat(str(":"), json(at(a, j)))));
      }
      r = cat(str("{"), cat(join(parts, str(",")), str("}")));
    }
    break;
  }
  case 31:
    r = decode(a, b);
    break;
  case 27:
    r = flag(text(a)->n >= text(b)->n && find(a.p, b.p, a.p->n - b.p->n) >= 0);
    break;
  case 28: {
    r = map();
    put(r, str("托管字节"), num(g->used));
    put(r, str("回收次数"), num(g->rounds));
    put(r, str("回收对象"), num(g->freed));
    put(r, str("对象数"), num(g->objects));
    put(r, str("峰值字节"), num(g->peak));
    break;
  }
  case 29: {
    V t = split(a, str("|"));
    r = fail("未知成员");
    for (int j = 0; j < t.p->n; j++)
      if (!cmp(text(at(t, j)), text(b)))
        r = ok(b);
    break;
  }
  case 30: {
    V lines = split(c, str("|"));
    r = fail(
        cat(cat(cat(cat(str("状态「"), a), str("」不允许「")), b), str("」"))
            .p->s);
    for (int j = 0; j < lines.p->n; j++) {
      V row = split(at(lines, j), str(","));
      if (row.p->n == 3 && !cmp(text(at(row, 0)), text(a)) &&
          !cmp(text(at(row, 1)), text(b)))
        r = ok(at(row, 2));
    }
    break;
  }
  default:
    die("未知内置操作");
  }
  push(r);
}
void q_exit(void) { ExitProcess(0); }
static int allowed(int bit) {
  W buf[1024];
  N n = GetEnvironmentVariableW(L"QIMO_ALLOW", buf, 1024);
  if (n == 0)
    return 1;
  need(n < 1024, "权限过长 [E305]");
  int j = 0;
  while (j < n) {
    int k = j;
    while (k < n && buf[k] != 44 && buf[k] != 0xff0c && buf[k] != 0x3001)
      k++;
    if (k - j == 2 && buf[j] == (bit == 1 ? 0x6587 : 0x7ec8) &&
        buf[j + 1] == (bit == 1 ? 0x4ef6 : 0x7aef))
      return 1;
    j = k + 1;
  }
  return 0;
}
void q_policy(int mask) {
  if ((mask & 1) && !allowed(1))
    die("拒绝文件访问 [E305]");
  if ((mask & 2) && !allowed(2))
    die("拒绝终端访问 [E305]");
}
void q_start(void) {
  g = HeapAlloc(GetProcessHeap(), 8, sizeof(State));
  if (!g)
    ExitProcess(1);
  g->limit = 524288;
  SetConsoleOutputCP(65001);
  int n = 0;
  W **a = CommandLineToArgvW(GetCommandLineW(), &n);
  need(a != 0, "参数失败");
  g->args = list();
  for (int j = 1; j < n; j++)
    append(g->args, utf8(a[j]));
  LocalFree(a);
  g->args.p->shared = 1;
}

I q_take(void) {
  V a = pop();
  need(a.t == INT, "需要整数");
  return a.i;
}
void q_overflow(void) { die("整数溢出 [E110]"); }
