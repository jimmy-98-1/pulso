export function shipStyle(name){
  const pilot=name?.trim().toLowerCase();
  if(pilot==="jimmy") return "ship-jimmy";
  if(pilot==="ely") return "ship-ely";
  if(pilot==="paula") return "ship-paula";
  return "ship-default";
}
