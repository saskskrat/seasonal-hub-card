import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { beforeEach } from "bun:test";
import { _resetPlanState } from "../src/plan";

GlobalRegistrator.register({ url: "http://localhost/", width: 800, height: 600 });

// The plan keeps a little in-memory state (in-flight locks, recent create/delete): start every test clean.
beforeEach(() => _resetPlanState());
