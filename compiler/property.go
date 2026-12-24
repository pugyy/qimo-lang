package main

func testable(c *compiler, t string) bool {
	if list(t) {
		t = elem(t)
	}
	return t == "整数" || t == "布尔" || t == "文本" || t == "小数" || c.unit(t)
}
func (c *compiler) testDomain(x *expr, ty string) value {
	sequence := "列表[" + ty + "]"
	if x.kind != "call" || (x.t.text != "边界" && x.t.text != "随机") {
		return c.typed(x, sequence)
	}
	if list(ty) {
		x.t.failCode("E100", "列表请提供显式样例，如 [[1,2],[]]")
	}
	c.checkType(ty, x.t)
	if x.t.text == "边界" {
		if len(x.args) != 0 {
			x.t.failCode("E100", "边界不接受参数")
		}
		return typedValue(sequence)
	}
	if len(x.args) != 2 && len(x.args) != 4 {
		x.t.failCode("E100", "随机（种子，数量）或 随机（种子，数量，下限，上限）")
	}
	c.typed(x.args[0], "整数")
	c.typed(x.args[1], "整数")
	if len(x.args) == 4 {
		if ty != "整数" && (!c.unit(ty) || fractional(ty)) {
			x.t.failCode("E107", "自定义随机上下限只适用于整数与整数单位")
		}
		c.typed(x.args[2], ty)
		c.typed(x.args[3], ty)
	}
	return typedValue(sequence)
}
