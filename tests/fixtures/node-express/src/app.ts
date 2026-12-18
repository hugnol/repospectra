import express from "express";

const app = express();
const router = express.Router();

app.get("/", (_req, res) => res.send("ok"));
router.post("/widgets", (_req, res) => res.send("ok"));
app.use("/api", router);

export default app;
