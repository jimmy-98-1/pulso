export function shipStyle(name){
  const pilot=name?.trim().toLowerCase();
  if(pilot==="jimmy") return "ship-jimmy";
  if(pilot==="ely") return "ship-ely";
  return "ship-default";
}
