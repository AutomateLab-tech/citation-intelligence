import { describe,it,expect,vi } from "vitest";
import { request } from "undici";
import { fetchText,ToolFetchError } from "../src/lib/fetch.js";
import { log } from "../src/lib/log.js";
vi.mock("undici",()=>({request:vi.fn()}));
describe("credential-bearing request diagnostics",()=>{
 it("redacts query credentials from network exceptions",async()=>{
  vi.mocked(request).mockRejectedValue(new Error("failed fixture-sensitive-key"));
  try{await fetchText("https://example.com/api?apikey=fixture-sensitive-key",{redactQueryParams:["apikey"]});throw new Error("expected failure");}catch(error){expect(error).toBeInstanceOf(ToolFetchError);expect(JSON.stringify(error)).not.toContain("fixture-sensitive-key");}
 });
 it("redacts rate-limit logs while preserving normal successful requests",async()=>{
  const warn=vi.spyOn(log,"warn").mockImplementation(()=>undefined);
  vi.mocked(request).mockResolvedValue({statusCode:429,body:{text:async()=>"limited"}} as never);
  expect((await fetchText("https://example.com/api?apikey=fixture-sensitive-key",{redactQueryParams:["apikey"]})).status).toBe(429);
  expect(JSON.stringify(warn.mock.calls)).not.toContain("fixture-sensitive-key");warn.mockRestore();
  vi.mocked(request).mockResolvedValue({statusCode:200,body:{text:async()=>"valid"}} as never);
  expect((await fetchText("https://example.com/api")).text).toBe("valid");
 });
});
