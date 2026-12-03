import { sleep } from "./async.js";

export const averageDelayMs = 425;

export async function checkLotteryNumber(number, { signal } = {}) {
  const ticket = String(number);
  const ending = Number(ticket.slice(-2));
  const latency = ticket.endsWith("9") ? 1_600 : 250 + (ending % 6) * 70;
  await sleep(latency, { signal });

  if (ticket.startsWith("000")) {
    throw new Error("Жишиг серверийн санамсаргүй алдаа (000xxx дугаар).");
  }

  return {
    number: ticket,
    won: ticket.endsWith("7"),
    prize: ticket.endsWith("7") ? "Урамшууллын эрх" : null,
    checkedAt: new Date().toISOString(),
    latency
  };
}
