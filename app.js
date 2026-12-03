import { checkMany } from "./async.js";
import { averageDelayMs, checkLotteryNumber } from "./mockApi.js";

const labels = {
  checked: "Шалгасан",
  invalid: "Буруу дугаар",
  timeout: "Хугацаа дууссан",
  error: "Серверийн алдаа",
  aborted: "Цуцалсан"
};

export function parseNumbers(value) {
  return String(value ?? "").split(/[\s,;]+/).map((number) => number.trim()).filter(Boolean);
}

export function setBusy(elements, busy) {
  elements.form.setAttribute("aria-busy", String(busy));
  elements.submitButton.disabled = busy;
  elements.cancelButton.disabled = !busy;
}

export function showResult(container, results) {
  const items = results.map((entry) => {
    const item = container.ownerDocument.createElement("li");
    item.className = `result-item result-item--${entry.status}`;
    const detail = entry.status === "checked"
      ? entry.result?.won ? `Хожсон: ${entry.result.prize}` : "Хожоогүй"
      : entry.message;
    item.textContent = `${entry.number || "(хоосон)"} — ${labels[entry.status] || entry.status}: ${detail || ""}`;
    return item;
  });
  container.replaceChildren(...items);
}

function limitForMode(mode, count) {
  if (mode === "sequential") return 1;
  if (mode === "three") return 3;
  return Math.max(1, count);
}

export async function onSubmit(event, {
  elements,
  checkManyFn = checkMany,
  api = checkLotteryNumber,
  timeoutMs = 1_200,
  averageMs = averageDelayMs,
  setController = () => {}
}) {
  event.preventDefault();
  const numbers = parseNumbers(elements.numberInput.value);
  if (numbers.length === 0) {
    elements.status.textContent = "Шалгах сугалааны дугаараа оруулна уу.";
    elements.numberInput.focus();
    return;
  }

  const controller = new AbortController();
  setController(controller);
  setBusy(elements, true);
  elements.status.textContent = "Шалгаж байна…";
  const mode = elements.modeSelect.value;
  const limit = limitForMode(mode, numbers.length);
  const startedAt = performance.now();

  try {
    const results = await checkManyFn(numbers, {
      limit,
      api,
      timeoutMs,
      signal: controller.signal
    });
    const elapsed = performance.now() - startedAt;
    const theoretical = Math.ceil(numbers.length / limit) * averageMs;
    showResult(elements.results, results);
    elements.status.textContent =
      `${results.length} дугаар шалгав · Бодит: ${Math.round(elapsed)} мс · ` +
      `Онолын ойролцоо: ${theoretical} мс (${limit === 1 ? "дараалан" : `зэрэг ${limit}`})`;
  } catch (error) {
    elements.status.textContent = `Шалгалт амжилтгүй: ${error.message}`;
  } finally {
    setBusy(elements, false);
    setController(null);
  }
}

export function createPageController(options) {
  let activeController = null;
  return {
    onSubmit: (event) => onSubmit(event, {
      ...options,
      setController: (controller) => { activeController = controller; }
    }),
    cancel: () => activeController?.abort()
  };
}

if (typeof document !== "undefined") {
  const form = document.querySelector("#lottery-form");
  if (form) {
    const elements = {
      form,
      numberInput: document.querySelector("#ticket-numbers"),
      modeSelect: document.querySelector("#check-mode"),
      submitButton: document.querySelector("#submit-button"),
      cancelButton: document.querySelector("#cancel-button"),
      status: document.querySelector("#status"),
      results: document.querySelector("#results")
    };
    const controller = createPageController({ elements });
    form.addEventListener("submit", controller.onSubmit);
    elements.cancelButton.addEventListener("click", controller.cancel);
  }
}
