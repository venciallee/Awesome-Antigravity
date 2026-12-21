import {randomUUID} from "node:crypto";

// A form is scoped to one live tools/call. Replies are MCP responses, never
// tool inputs, chat text or a reusable permission file.
export class Elicitation {
  #pending = new Map();
  #enabled = false;
  #closed = false;
  constructor(send, timeout = 45000) {
    this.send = send;
    this.timeout = timeout;
  }
  initialize(capabilities) {
    const capability = capabilities?.elicitation;
    this.#enabled = !!capability && typeof capability === "object" &&
      !Array.isArray(capability) && (Object.keys(capability).length === 0 ||
        (!!capability.form && typeof capability.form === "object"));
  }
  get available() { return this.#enabled && !this.#closed; }
  ask(callId, message, choices = ["Deny", "Allow"]) {
    if (!this.available || callId == null) return Promise.resolve("unsupported");
    const id = "review-" + randomUUID();
    return new Promise(resolve => {
      const finish = decision => {
        clearTimeout(timer);
        this.#pending.delete(id);
        resolve(decision);
      };
      const timer = setTimeout(()=>finish("timeout"), this.timeout);
      this.#pending.set(id,{callId,finish,choices});
      try {
        this.send({jsonrpc:"2.0",id,method:"elicitation/create",params:{
          mode:"form", message,
          requestedSchema:{type:"object",properties:{
            decision:{type:"string",title:"Decision",enum:choices}
          }, required:["decision"]}
        }});
      } catch { finish("unavailable"); }
    });
  }
  respond({id,result,error}) {
    const request = this.#pending.get(id);
    if (!request) return;
    const choice = result?.content?.decision;
    if (error) request.finish("unavailable");
    else if (result?.action === "decline") request.finish("Deny");
    else if (result?.action === "accept" && request.choices.includes(choice))
      request.finish(choice);
    else request.finish("cancel");
  }
  cancel(callId) {
    for (const r of this.#pending.values()) if (r.callId === callId) r.finish("cancel");
  }
  close() {
    this.#closed = true;
    for (const r of this.#pending.values()) r.finish("disconnected");
  }
}
