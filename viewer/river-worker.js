import { solveRiver } from "./river-solver.js";

self.onmessage = e => {
  try {
    const result = solveRiver(e.data, status => self.postMessage({ status }));
    self.postMessage({ result });
  } catch (err) {
    self.postMessage({ error: err.message });
  }
};
