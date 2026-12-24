#ifndef QIMO_RULE_INCLUDED
#define QIMO_RULE_INCLUDED
#include <stdint.h>
#include <stddef.h>
typedef struct { const char *value; const char *reason; int line; } qimo_answer;
#define QIMO_ARITY 2
#define QIMO_COLUMN_0 "\350\272\253\344\273\275"
#define QIMO_TYPE_0 "\345\256\242\347\276\244"
#define QIMO_MEMBER_0_0 "\346\231\256\351\200\232"
#define QIMO_MEMBER_0_1 "\344\274\232\345\221\230"
#define QIMO_MEMBER_0_2 "\345\221\230\345\267\245"
#define QIMO_COLUMN_1 "\351\207\221\351\242\235"
#define QIMO_TYPE_1 "\345\205\203"
static inline int qimo_decide(const int64_t *x, size_t n, qimo_answer *out){
 if (!out || !x || n != QIMO_ARITY) return 0;
 if (x[0]<0 || x[0]>=3) return 0;
 if (1 && x[0]>=INT64_C(0) && x[0]<=INT64_C(2) && x[1]<=(-INT64_C(1))) {out->value="\060\345\205\203";out->reason="\351\200\200\346\254\276\345\205\215\351\202\256";out->line=5;return 1;}
 if (1 && x[0]>=INT64_C(2) && x[0]<=INT64_C(2) && x[1]>=INT64_C(0)) {out->value="\060\345\205\203";out->reason="\345\221\230\345\267\245\345\205\215\351\202\256";out->line=6;return 1;}
 if (1 && x[0]>=INT64_C(1) && x[0]<=INT64_C(1) && x[1]>=INT64_C(0) && x[1]<=INT64_C(49)) {out->value="\065\345\205\203";out->reason="\344\274\232\345\221\230\345\237\272\347\241\200\350\277\220\350\264\271";out->line=7;return 1;}
 if (1 && x[0]>=INT64_C(1) && x[0]<=INT64_C(1) && x[1]>=INT64_C(50)) {out->value="\060\345\205\203";out->reason="\344\274\232\345\221\230\346\273\241\040\065\060\040\345\205\203\345\205\215\351\202\256";out->line=8;return 1;}
 if (1 && x[0]>=INT64_C(0) && x[0]<=INT64_C(0) && x[1]>=INT64_C(0) && x[1]<=INT64_C(98)) {out->value="\070\345\205\203";out->reason="\346\231\256\351\200\232\345\237\272\347\241\200\350\277\220\350\264\271";out->line=9;return 1;}
 if (1 && x[0]>=INT64_C(0) && x[0]<=INT64_C(0) && x[1]>=INT64_C(99)) {out->value="\060\345\205\203";out->reason="\346\231\256\351\200\232\346\273\241\040\071\071\040\345\205\203\345\205\215\351\202\256";out->line=10;return 1;}
 return 0;
}
#endif
