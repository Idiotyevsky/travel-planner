import { parseJson } from './validation';

/** One bounded formatting correction, before any consumer discards a response.
 * Provider/account failures are outside this function and are never retried here. */
export async function readStructuredResponse(text:string, correct:(text:string,error:string)=>Promise<string>):Promise<unknown> {
 try{return parseJson(text);}catch(error){
  const corrected=await correct(text,error instanceof Error?error.message:'JSON格式无效');
  return parseJson(corrected);
 }
}
