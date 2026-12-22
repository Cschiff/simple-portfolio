"use strict";

// Node 24 treats `node --test tests/unit` as a module path; this loads the suite.
require("./indicators.test.js");
require("./storage.test.js");
require("./quotes.test.js");
require("./bug-regressions.test.js");
