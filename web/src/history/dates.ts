// Dates in the style of hosted editor history lists: "19th December · 1:20 pm".
const months = ["January","February","March","April","May","June","July","August","September","October","November","December"];
function ordinal(day:number){
    const tens = day % 100, last = day % 10;
    return day + (tens > 10 && tens < 14 ? "th" : last === 1 ? "st" : last === 2 ? "nd" : last === 3 ? "rd" : "th");
}
export function clock(time:number){
    const date = new Date(time), hours = date.getHours();
    return (hours % 12 || 12) + ":" + String(date.getMinutes()).padStart(2,"0") + " " + (hours < 12 ? "am" : "pm");
}
export const longDate = (time:number) => ordinal(new Date(time).getDate()) + " " + months[new Date(time).getMonth()];
export function day(time:number){
    const start = new Date(); start.setHours(0,0,0,0);
    const value = new Date(time); value.setHours(0,0,0,0);
    const days = Math.round((start.getTime() - value.getTime()) / 86400000);
    return days === 0 ? "Today" : days === 1 ? "Yesterday" : longDate(time) + (value.getFullYear() !== start.getFullYear() ? " " + value.getFullYear() : "");
}

