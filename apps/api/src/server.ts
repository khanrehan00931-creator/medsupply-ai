import { app } from "./app.js";

const parsedPort = Number(process.env.PORT);
const port = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 4000;

app.listen(port, "127.0.0.1", () => {
  console.log(`MedSupply AI API listening at http://127.0.0.1:${port}`);
});