#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// The npx entry point. Everything testable lives in main.ts.
import { runFromProcess } from "./main.js";

await runFromProcess();
