// Whether the editor reaches the server. Every live request reports here, and
// "Try Now" wakes every request that waits to try again.
type Listener=(retryAt:number|null)=>void;
const listeners=new Set<Listener>();
const wakers=new Set<()=>void>();
let retryAt:number|null=null;

export const connection={
    /** A request failed. The next try is after `delay` milliseconds. */
    lost(delay:number){
        retryAt=Date.now()+delay;
        for(const listener of listeners)listener(retryAt);
    },
    reached(){
        if(retryAt===null)return;
        retryAt=null;
        for(const listener of listeners)listener(null);
    },
    listen(listener:Listener){listeners.add(listener);listener(retryAt);return ()=>{listeners.delete(listener);};},
    tryNow(){for(const wake of [...wakers])wake();},
};

/** Wait before trying again, unless someone chooses "Try Now". */
export function pause(delay:number){
    connection.lost(delay);
    return new Promise<void>(done=>{
        const wake=()=>{clearTimeout(timer);wakers.delete(wake);done();};
        const timer=setTimeout(wake,delay);
        wakers.add(wake);
    });
}
