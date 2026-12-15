-- Upstream failures: 90% /hello, 5% /fail (503, retried within the budget), 5% /reset (connection reset).
package.path = "/scripts/?.lua;" .. package.path
local common = require("common")

function init(args)
  common.seed()
end

function request()
  local r = math.random(100)
  if r <= 5 then
    return wrk.format("GET", "/fail")
  elseif r <= 10 then
    return wrk.format("GET", "/reset")
  end
  return wrk.format("GET", "/hello")
end
