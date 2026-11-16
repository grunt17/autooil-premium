export const categories = [
  {id:'engine', name:'Моторные масла', description:'Для бензиновых и дизельных двигателей'},
  {id:'atf', name:'Масла для АКПП', description:'Для автоматических коробок передач'},
  {id:'mtf', name:'Масла для МКПП', description:'Для механических коробок передач'},
  {id:'gear', name:'Масла для редукторов', description:'Для мостов и раздаточных коробок'},
  {id:'brake', name:'Тормозные жидкости', description:'Для гидравлических тормозных систем'},
  {id:'coolant', name:'Антифризы', description:'Для систем охлаждения двигателя'},
  {id:'cvt', name:'Масла для CVT', description:'Для вариаторов'},
];
export const brands = ['Mobil','Castrol','Shell','Liqui Moly','Total','Ravenol','Valvoline','ZIC','Fuchs','Motul','ZF'];
const entry = (id, name, brand, category, viscosity, volume, price, stock, badge, spec) =>
  ({id,name,brand,category,viscosity,volume,price,stock,badge,spec,image:id<=11?'/assets/product-'+id+'.webp':null});
export const products = [
  entry(1,'Liqui Moly Top Tec 4200','Liqui Moly','engine','5W-30',4,5490,18,'Хит','ACEA C3'),
  entry(2,'Shell Helix Ultra','Shell','engine','5W-40',4,4990,20,'Популярное','ACEA A3/B4'),
  entry(3,'Mobil 1 ESP','Mobil','engine','5W-30',4,6490,16,'','ACEA C3'),
  entry(4,'Castrol EDGE','Castrol','engine','5W-30',4,5790,14,'','ACEA C3'),
  entry(5,'Total Quartz 9000','Total','engine','5W-40',4,4690,12,'','ACEA A3/B4'),
  entry(6,'Ravenol ATF 6HP Fluid','Ravenol','atf','ATF',4,5990,12,'Хит','Для ряда АКПП ZF 6HP'),
  entry(7,'Mobil ATF 3309','Mobil','atf','ATF',1,1890,18,'','JWS 3309'),
  entry(8,'Shell Spirax S6 GXME','Shell','mtf','75W-80',4,3890,15,'','API GL-4'),
  entry(9,'Castrol Transmax Manual','Castrol','mtf','75W-90',1,1690,20,'','API GL-4'),
  entry(10,'ZF LifeguardFluid 8','ZF','atf','ATF',1,3390,14,'','Для ряда АКПП ZF 8HP'),
  entry(11,'Motul 8100 X-clean','Motul','engine','5W-40',5,7490,9,'','ACEA C3'),
  entry(12,'ZIC GFT','ZIC','gear','75W-90',1,1790,13,'','API GL-4/GL-5'),
  entry(13,'Motul DOT 4','Motul','brake','DOT 4',0.5,890,20,'','FMVSS 116 DOT 4'),
  entry(14,'Liqui Moly Kühlerfrostschutz KFS 12+','Liqui Moly','coolant','G12+',1,1290,16,'','Концентрат'),
  entry(15,'Ravenol CVTF NS2/J1 Fluid','Ravenol','cvt','CVT',4,5590,10,'','Для ряда вариаторов с требованиями NS-2/J1'),
  entry(16,'Valvoline SynPower Gear Oil','Valvoline','gear','75W-90',1,1890,11,'','API GL-5'),
  entry(17,'Fuchs TITAN SINTOPOID','Fuchs','gear','75W-90',1,2190,10,'','API GL-5'),
];
export const shipping = {pickup:{name:'Самовывоз',price:0},courier:{name:'Доставка по городу',price:490}};
