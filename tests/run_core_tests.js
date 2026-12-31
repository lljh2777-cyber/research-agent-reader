"use strict";

const { runTests, scriptsFor } = require("./test-manifest.cjs");
const status = runTests("core");
if (status) process.exit(status);
console.log(`CORE_TESTS_OK (${scriptsFor("core").length} scripts)`);
