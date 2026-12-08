import { app } from "./app.js";

const parsedPort = Number(process.env.PORT);
const port = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 4000;
const host = process.env.HOST?.trim() || "0.0.0.0";

app.listen(port, host, () => {
  console.log(`MedSupply AI API listening at http://${host}:${port}`);
});
