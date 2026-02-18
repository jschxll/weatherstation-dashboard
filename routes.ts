import express from 'express';
import { indexRoute } from './routes/index.js';
import { refreshDataRoute } from './routes/refreshData.js';

export default function(app: express.Application) {
    app.use(express.json());
    app.use("/", indexRoute);
    app.use("/api/refreshData", refreshDataRoute);
}