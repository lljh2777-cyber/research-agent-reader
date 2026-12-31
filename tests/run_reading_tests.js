"use strict";

const { runTests } = require("./test-manifest.cjs");
const status = runTests("reading");
if (status) process.exit(status);
console.log("READING_ALL_TESTS_OK");
