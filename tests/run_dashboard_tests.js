"use strict";

const { checkManifest, runTests } = require("./test-manifest.cjs");

checkManifest();
const offline = process.argv.includes("--offline");
const status = runTests(offline ? "offline" : "ci");
if (status) process.exit(status);
console.log(offline ? "OFFLINE_TESTS_OK" : "AGENT_DASHBOARD_ALL_TESTS_OK");
