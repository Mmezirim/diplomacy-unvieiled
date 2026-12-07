'use strict';

// Supabase when configured (always, in production); otherwise a local JSON file
// so development and the tests run with nothing to set up.

const config = require('./config');

module.exports = config.supabase ? require('./store-supabase') : require('./store-file');
