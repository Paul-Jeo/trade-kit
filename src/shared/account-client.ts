export type User={id:string;name:string;role:'admin'|'member'};
export type Session={configured:boolean;user:User|null;openAccess?:boolean;standalone?:boolean};
export async function accountRequest<T>(path:string,body?:unknown):Promise<T> {
 const r=await fetch(path,body===undefined?undefined:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 const result=await r.json();if(!r.ok)throw new Error(result.error||'请求失败，请重试');return result as T;
}
