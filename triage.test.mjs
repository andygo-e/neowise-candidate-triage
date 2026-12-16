import assert from "node:assert/strict";
import { once } from "node:events";
import { after, test } from "node:test";
import { runInNewContext } from "node:vm";
import { server } from "./server.mjs";

server.listen(0, "127.0.0.1");
await once(server, "listening");
after(() => new Promise(resolve => server.close(resolve)));

const base = `http://127.0.0.1:${server.address().port}/`;
const draft = "Спасибо за обращение. Уточним детали заявки.";

async function post(body) {
  const response = await fetch(new URL("/api/triage", base), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });
  return { code: response.status, data: await response.json() };
}

for (const [text, topic] of [
  ["Какая цена?", "pricing"],
  ["Сколько ждать доставку?", "delivery"],
  ["Здравствуйте!", "other"],
]) {
  test(`Разбор заявки по теме ${topic}`, async () => {
    assert.deepEqual(await post(JSON.stringify({ text })), {
      code: 200,
      data: { status: "ready", topic, draft },
    });
  });
}

for (const body of [
  '{"text":""}', '{"text":"   "}', '{}', '{"text":1}', '{"text":null}', 'null', '{', '',
]) {
  test(`Неверный ввод ${body || "(пустое тело)"}`, async () => {
    assert.deepEqual(await post(body), { code: 400, data: { status: "invalid_input" } });
  });
}

for (const text of [
  "[timeout]", "[error]", "[bad-json]", "[bad-topic]", "[empty-draft]", "[bad-topic] [empty-draft]",
]) {
  test(`Ручной разбор при ${text}`, async () => {
    const start = performance.now();
    const result = await post(JSON.stringify({ text }));
    const elapsed = performance.now() - start;
    if (text === "[timeout]") {
      // Даём запас на HTTP и планировщик, но не ждём все 1200 мс имитатора.
      assert.ok(elapsed >= 250 && elapsed < 600, `Ожидание заняло ${Math.round(elapsed)} мс`);
    }
    assert.deepEqual(result, {
      code: 200,
      data: { status: "manual_review", topic: null, draft: null },
    });
  });
}

// Выполняем скрипт страницы с настоящим API. Управляем только моментом
// передачи ответа в форму, чтобы воспроизвести обратный порядок без таймеров.
async function openForm() {
  const page = await fetch(base);
  const html = await page.text();
  const [, script] = html.match(/<script type="module">([\s\S]*?)<\/script>/);
  const elements = {};
  const document = {
    querySelector(selector) {
      return elements[selector] ??= {
        textContent: "",
        addEventListener(name, handler) { this[name] = handler; },
      };
    },
  };
  const deliveries = [];
  runInNewContext(script, {
    document,
    fetch(path, options) {
      const response = fetch(new URL(path, base), options);
      return new Promise(resolve => deliveries.push(() => resolve(response)));
    },
  });
  const input = document.querySelector("#message");
  return {
    input,
    submit(text) {
      input.value = text;
      input.input();
      const done = elements.form.submit({ preventDefault() {} });
      const deliver = deliveries.shift();
      return async () => {
        deliver?.();
        await done;
      };
    },
    text() { return Object.values(elements).map(el => el.textContent).join("\n"); },
  };
}

test("Форма убирает черновик при новой отправке и показывает ручной разбор при сбое", async () => {
  const form = await openForm();
  const success = form.submit("Какая цена?");
  await success();
  assert.ok(form.text().includes(draft));

  const failure = form.submit("[error]");
  assert.ok(!form.text().includes(draft), "Остался прошлый черновик");
  await failure();
  assert.match(form.text(), /вручную/);
  assert.equal(form.input.value, "[error]");
  assert.doesNotMatch(form.text(), /Стоимость/);
  assert.ok(!form.text().includes(draft));
});

for (const [first, second, expected] of [
  ["Доставка", "Цена", /Стоимость/],
  ["Доставка", "[error]", /вручную/],
  ["[error]", "Доставка", /Доставка/],
]) {
  test(`Ответ на «${first}» не перезаписывает более свежий результат для «${second}»`, async () => {
    const form = await openForm();
    const deliverFirst = form.submit(first);
    const deliverSecond = form.submit(second);
    await deliverSecond();
    const latest = form.text();
    assert.match(latest, expected);
    await deliverFirst();
    assert.equal(form.text(), latest);
  });
}

test("Пустой ввод отменяет показ результата предыдущей заявки", async () => {
  const form = await openForm();
  const deliverFirst = form.submit("Доставка");
  const submitEmpty = form.submit("   ");
  await submitEmpty();
  await deliverFirst();
  assert.match(form.text(), /Введите текст заявки/);
  assert.ok(!form.text().includes(draft));
});
