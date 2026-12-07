'use strict';

// Server-side Supabase client. It uses the service-role key, which bypasses
// row-level security, so it must only ever live on the server (never in public/).

const { createClient } = require('@supabase/supabase-js');
const config = require('./config');

const client = config.supabase
  ? createClient(config.supabase.url, config.supabase.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
  : null;

module.exports = { client };
