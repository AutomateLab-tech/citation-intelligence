import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fetchText, ToolFetchError } from "../src/lib/fetch.js";
import { fetchBingQueryStats } from "../src/adapters/bing-webmaster.js";
vi.mock("../src/lib/fetch.js", async (original) => ({...await original<typeof import("../src/lib/fetch.js")>(),fetchText:vi.fn()}));
const row={Query:"workflow automation",Impressions:100,Clicks:4,AvgImpressionPosition:7,AvgClickPosition:5,Date:"/Date(1791936000000+0100)/"};
beforeEach(()=>{vi.clearAllMocks();process.env.BING_WEBMASTER_API_KEY="fixture-webmaster-key";});
afterEach(()=>{delete process.env.BING_WEBMASTER_API_KEY;delete process.env.BING_API_KEY;});
describe("Bing JSON transport",()=>{
 it("returns validated query statistics through JSON",async()=>{
  vi.mocked(fetchText).mockResolvedValue({text:JSON.stringify({d:[row]}),status:200,finalUrl:""});
  expect(await fetchBingQueryStats("https://example.com/")).toEqual([{query:row.Query,impressions:100,clicks:4,position:7}]);
  const [url,opts]=vi.mocked(fetchText).mock.calls[0];expect(new URL(url).pathname).toBe("/webmaster/api.svc/json/GetQueryStats");expect(opts).toMatchObject({headers:{accept:"application/json"},redactQueryParams:["apikey"]});
 });
 it("distinguishes empty data from malformed responses",async()=>{
  vi.mocked(fetchText).mockResolvedValue({text:'{"d":[]}',status:200,finalUrl:""});expect(await fetchBingQueryStats("https://example.com/")).toEqual([]);
  for(const text of ['<html>error</html>',JSON.stringify({d:[{...row,Impressions:"bad"}]})]){
   vi.mocked(fetchText).mockResolvedValue({text,status:200,finalUrl:""});await expect(fetchBingQueryStats("https://example.com/")).rejects.toThrow("Invalid Bing QueryStats");
  }
 });
 it("keeps canonical auth and omits credentials from HTTP errors",async()=>{
  delete process.env.BING_WEBMASTER_API_KEY;process.env.BING_API_KEY="legacy-local-key";
  await expect(fetchBingQueryStats("https://example.com/")).rejects.toBeInstanceOf(ToolFetchError);
  process.env.BING_WEBMASTER_API_KEY="fixture-webmaster-key";
  vi.mocked(fetchText).mockResolvedValue({text:"denied",status:403,finalUrl:""});
  try{await fetchBingQueryStats("https://example.com/");throw new Error("expected denial");}catch(e){expect(JSON.stringify(e)).not.toContain("fixture-webmaster-key");expect((e as ToolFetchError).toolError.status).toBe(403);}
 });
});
