import { createApp } from "./app.js";
import { config } from "./config.js";
import { startSimulator } from "./services/orders.js";

const app = createApp();
app.listen(config.port, () => {
  console.log(`Twiggy API listening on :${config.port}  (REST /api, MCP /mcp)`);
  startSimulator();
});
