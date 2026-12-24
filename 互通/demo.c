#include "shipping.h"
#include <stdio.h>
int main(void) {
    int64_t order[] = {1, 50};
    qimo_answer hit;
    if (!qimo_decide(order, 2, &hit)) return 1;
    printf("%s %s %d\n",hit.value,hit.reason,hit.line);
    order[0] = 9;
    return qimo_decide(order, 2, &hit) ? 2 : 0;
}
