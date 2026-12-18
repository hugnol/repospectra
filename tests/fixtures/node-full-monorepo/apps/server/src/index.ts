import { Hono } from "hono";

const app = new Hono();

app.get("/api/health", (c) => c.json({ ok: true }));
app.post("/api/items", (c) => c.json({ ok: true }));
app.get(`/api/items/${"id"}`, (c) => c.json({ ok: true }));

export const port = process.env.PORT;
export const jwtSecret = process.env.JWT_SECRET;
// biome-ignore lint/complexity/useLiteralKeys: fixture exercises bracket env references
export const databaseUrl = process.env["DATABASE_URL"];
export const mode = import.meta.env.VITE_MODE;
export const bunPort = Bun.env.BUN_PORT;

export default app;
