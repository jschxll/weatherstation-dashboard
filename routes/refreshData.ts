import express from "express";

const router = express.Router();
export let REFRESH: boolean = false;

export function setRefreshState(refreshState: boolean) {
    REFRESH = refreshState;
}

router.post("/", (req, _res) => {
    const { state } = req.body;
    REFRESH = state;
});

export const refreshDataRoute = router;