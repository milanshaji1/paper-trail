// Runs at most `max` jobs at a time. The others wait their turn, in order.
export function limiter(max) {
  let running = 0;
  const waiting = [];
  return async (job) => {
    if (running < max) running++;
    else await new Promise((start) => waiting.push(start));
    try {
      return await job();
    } finally {
      const start = waiting.shift();
      if (start) start(); // hands its place to the next in line
      else running--;
    }
  };
}
