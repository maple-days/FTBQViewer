const test = require("node:test");
const assert = require("node:assert/strict");
const SNBT = require("../snbt.js");

test("解析无逗号 compound", () => {
  const data = SNBT.parse('{id: "abc" title: "章节" quests: [ { id: "q1" } ]}');
  assert.equal(data.id, "abc");
  assert.equal(data.title, "章节");
  assert.equal(data.quests.length, 1);
  assert.equal(data.quests[0].id, "q1");
});

test("数字后缀与原始写法保留", () => {
  const data = SNBT.parse("{x: 0.25d y: 123L z: 0b w: 1.5f}");
  assert.equal(data.x.__snbt, "number");
  assert.equal(data.x.value, 0.25);
  assert.equal(data.x.suffix, "d");
  const text = SNBT.stringify(data);
  assert.match(text, /0\.25d/);
  assert.match(text, /123L/);
  assert.match(text, /0b/);
  assert.match(text, /1\.5f/);
});

test("typed array", () => {
  const data = SNBT.parse("{a: [I; 1 2 3] b: [B; 1b, 2b]}");
  assert.equal(data.a.__snbt, "typed_array");
  assert.equal(data.a.type, "I");
  assert.equal(data.a.value.length, 3);
  assert.equal(data.b.type, "B");
  const text = SNBT.stringify(data);
  assert.match(text, /\[I;/);
  assert.match(text, /\[B;/);
});

test("注释与 // 风格", () => {
  const data = SNBT.parse("# top\n{\n  // x\n  a: 1\n}");
  assert.equal(data.a.value, 1);
});

test("字符串转义与单引号", () => {
  const data = SNBT.parse("{a: 'it\\'s' b: \"line\\nnext\"}");
  assert.equal(data.a, "it's");
  assert.equal(data.b, "line\nnext");
  assert.match(SNBT.stringify(data), /line\\nnext/);
});

test("布尔值与短数组写法", () => {
  const data = SNBT.parse("{a: true b: false c: [1 2]}");
  assert.equal(data.a, true);
  assert.equal(data.b, false);
  assert.equal(data.c.length, 2);
  assert.equal(SNBT.stringify(data.c), "[1 2]");
});

test("真实章节片段往返", () => {
  const text = `{
	title: "&6示例章节"
	quests: [
		{
			id: "06D5F1B2C3A4E5F6"
			x: 1.5d
			y: -2.25d
			dependencies: ["B"]
			tasks: [{ id: "T1", type: "item", item: "minecraft:stone" }]
		}
	]
}`;
  const data = SNBT.parse(text);
  assert.equal(data.quests.length, 1);
  assert.equal(data.quests[0].x.value, 1.5);
  const again = SNBT.parse(SNBT.stringify(data));
  assert.equal(again.quests[0].id, "06D5F1B2C3A4E5F6");
  assert.equal(again.quests[0].tasks[0].item, "minecraft:stone");
});

test("非法输入抛错", () => {
  assert.throws(() => SNBT.parse("{a 1}"), /Expected/);
  assert.throws(() => SNBT.parse("{a: 1} trailing"), /trailing/);
});
