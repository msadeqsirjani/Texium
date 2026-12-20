// Sizes for people, such as "12.5 MB". Storage limits use the same units.
export const MB=1<<20,GB=1<<30;

export function formatBytes(bytes:number){
    if(bytes<1024)return bytes+" bytes";
    const [unit,size]=bytes>=GB?["GB",GB]:bytes>=MB?["MB",MB]:["KB",1024];
    const value=bytes/size;
    return (value>=100||Number.isInteger(value)?Math.round(value):value.toFixed(1))+" "+unit;
}
