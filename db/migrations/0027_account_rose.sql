-- Each duelist's chosen Rose faction ("red", "white" or "green"); empty until chosen on first login.
ALTER TABLE accounts ADD COLUMN rose TEXT NOT NULL DEFAULT '';
