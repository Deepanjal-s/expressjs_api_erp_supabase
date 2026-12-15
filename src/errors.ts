export class ApiError extends Error {
  retryAfter?:number;
  constructor(public status:number,public code:string,message:string){super(message);}
}
