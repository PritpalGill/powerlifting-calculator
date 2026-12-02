import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import { score, type Formula } from "../src/scores.ts";
import { mountPowerliftingCalculator, type WidgetOptions } from "../src/widget.ts";

const { window } = new JSDOM("<!doctype html><html><body></body></html>");
globalThis.document = window.document;

const mockedTimers = new WeakSet<TestContext>();

/** Mount a calculator with mocked timers, so the status line's delay can be stepped through. */
function mount(t: TestContext, options: WidgetOptions = {}) {
  if (!mockedTimers.has(t)) t.mock.timers.enable({ apis: ["setTimeout"] });
  mockedTimers.add(t);
  const root = document.createElement("div");
  document.body.append(root);
  const widget = mountPowerliftingCalculator(root, options);
  t.after(() => { widget.destroy(); root.remove(); });
  const status = root.querySelector<HTMLElement>("[role=status]")!;
  const fields = root.querySelectorAll<HTMLInputElement>("input[type=number]");
  const type = (input: HTMLInputElement, value: string) => {
    input.value = value;
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  };
  const radio = (legend: string, label: string) => {
    const group = [...root.querySelectorAll("fieldset")].find((node) => node.querySelector("legend")!.textContent === legend)!;
    return [...group.querySelectorAll("label")].find((node) => node.textContent === label)!.querySelector("input")!;
  };
  return {
    root, status, type, radio,
    bodyweight: fields[0]!, result: fields[1]!, rivalBodyweight: fields[2]!, rivalResult: fields[3]!,
  };
}

function points(formula: Formula, bodyweightKg: number, resultKg: number) {
  return score(formula, { sex: "male", equipment: "classic", lift: "total", bodyweightKg, resultKg }).points.toFixed(2);
}

test("either/or choices are radio groups in a fieldset with a legend", (t) => {
  const { root } = mount(t);
  const groups = [...root.querySelectorAll("fieldset")];
  assert.deepEqual(groups.map((group) => group.firstElementChild!.textContent), ["Units", "Category", "Event", "Equipment"]);
  for (const group of groups) {
    assert.equal(group.firstElementChild!.tagName, "LEGEND");
    const radios = [...group.querySelectorAll<HTMLInputElement>("input")];
    assert.equal(radios.length, 2);
    assert.ok(radios.every((radio) => radio.type === "radio" && radio.name === radios[0]!.name));
    // Each radio is named by the label around it.
    assert.ok(radios.every((radio) => radio.parentElement!.tagName === "LABEL" && radio.parentElement!.textContent));
    assert.equal(radios.filter((radio) => radio.checked).length, 1);
  }
  assert.equal(new Set(groups.map((group) => group.querySelector("input")!.name)).size, groups.length);
  assert.equal(root.querySelector("button, [aria-pressed], [role=group]"), null);
});

test("two calculators on one page keep separate radio groups", (t) => {
  const first = mount(t);
  const second = mount(t);
  second.radio("Units", "lb").click();
  assert.ok(first.radio("Units", "kg").checked);
  assert.ok(second.radio("Units", "lb").checked);
});

test("choosing a radio updates the calculator", (t) => {
  const { root, radio } = mount(t);
  radio("Units", "lb").click();
  assert.ok(radio("Units", "lb").checked);
  assert.ok(!radio("Units", "kg").checked);
  assert.equal(root.querySelector("label.plc-field span")!.textContent, "Bodyweight (lb)");
  radio("Event", "Bench").click();
  assert.match(root.querySelector(".plc-pass-title")!.textContent!, /Bench press needed/);
});

test("one status line announces results; nothing else is live", (t) => {
  const { root, status } = mount(t);
  assert.deepEqual([...root.querySelectorAll("[aria-live], [role=status], [role=alert]")], [status]);
  assert.equal(status.textContent, "");
  t.mock.timers.tick(5000);
  assert.equal(status.textContent, "", "nothing is announced on load");
});

test("the status line speaks the scores once typing pauses", (t) => {
  const { status, type, bodyweight } = mount(t);
  type(bodyweight, "9");
  t.mock.timers.tick(300);
  type(bodyweight, "93");
  t.mock.timers.tick(699);
  assert.equal(status.textContent, "", "still typing");
  t.mock.timers.tick(1);
  assert.equal(status.textContent,
    `IPF GL ${points("ipfgl", 93, 600)}, DOTS ${points("dots", 93, 600)}, Wilks ${points("wilks", 93, 600)}`);
});

test("the status line is empty while the input is invalid", (t) => {
  const { status, type, bodyweight, result } = mount(t);
  type(result, "650");
  t.mock.timers.tick(700);
  assert.match(status.textContent!, /^IPF GL /);
  type(result, "");
  assert.equal(status.textContent, "", "cleared at once, not after the delay");
  t.mock.timers.tick(700);
  assert.equal(status.textContent, "");
  // Below IPF GL's minimum bodyweight only DOTS and Wilks are defined.
  type(result, "300");
  type(bodyweight, "38");
  t.mock.timers.tick(700);
  assert.equal(status.textContent, `DOTS ${points("dots", 38, 300)}, Wilks ${points("wilks", 38, 300)}`);
});

test("a change in the total-to-pass section speaks its result", (t) => {
  const { root, status, type, rivalResult } = mount(t);
  type(rivalResult, "660");
  t.mock.timers.tick(700);
  assert.match(status.textContent!, /^You need [\d.]+ kg at your 83 kg bodyweight: [\d.]+ DOTS points, against their [\d.]+\.$/);
  assert.equal(status.textContent, root.querySelector(".plc-pass-result")!.textContent);
  type(rivalResult, "");
  assert.equal(status.textContent, "", "no result while their total is missing");
});

test("choosing a radio speaks the new scores", (t) => {
  const { status, radio } = mount(t);
  radio("Equipment", "Equipped").click();
  t.mock.timers.tick(700);
  const equipped = score("ipfgl", { sex: "male", equipment: "equipped", lift: "total", bodyweightKg: 83, resultKg: 600 });
  assert.match(status.textContent!, new RegExp(`^IPF GL ${equipped.points.toFixed(2)}, DOTS `));
});

test("the status sentence uses the widget's locale", (t) => {
  const { status, type, bodyweight } = mount(t, { locale: "de-DE" });
  type(bodyweight, "93");
  t.mock.timers.tick(700);
  const german = (formula: Formula) => points(formula, 93, 600).replace(".", ",");
  assert.equal(status.textContent, `IPF GL ${german("ipfgl")}, DOTS ${german("dots")} und Wilks ${german("wilks")}`);
});

test("fields keep 16px text and can grow, so iOS does not zoom on focus", async () => {
  const css = await readFile(new URL("../src/widget.css", import.meta.url), "utf8");
  const input = css.match(/\.plc-input \{([^}]*)\}/)![1]!;
  assert.match(input, /font-size: max\(1rem, 1em\)/);
  assert.match(input, /min-height: 42px/);
  assert.doesNotMatch(input, /(^|[^-])height:/);
  assert.match(css, /@media \(forced-colors: active\) \{[^}]*:checked \{[^}]*Highlight/);
});
