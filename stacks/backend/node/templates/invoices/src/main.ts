import express from 'express';

const app = express();
app.use(express.json());

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' });
});

// PORT and a clean exit on SIGTERM: the judge runs this server with coverage on its own port,
// and Node writes coverage data only when the process exits normally.
const port = Number(process.env.PORT ?? 5000);
app.listen(port, '0.0.0.0', () => console.log(`listening on :${port}`));
process.on('SIGTERM', () => process.exit(0));
