// utils/cities.js — Tamil Nadu (+ Puducherry and a few big cities nearby) place coordinates for the "Nearby" radar.
// matchCity("Karaikudi, Sivagangai") -> { name, lat, lng }.  Spelling variants are matched loosely
// (Karaikudi / Karaikkudi, Trichy / Tiruchirappalli, Kovai / Coimbatore ...). Distances are straight-line and approximate.
// Format per line:  Name|latitude|longitude|alias1,alias2
const RAW = `
Chennai|13.0827|80.2707|madras,adyar,anna nagar,velachery,t nagar,porur,perungudi,guindy,mylapore,egmore,kodambakkam,tondiarpet,royapuram,madhavaram,sholinganallur,thiruvanmiyur,kilpauk,perambur,vadapalani,saidapet,nungambakkam,medavakkam,pallikaranai
Ambattur|13.1143|80.1548
Avadi|13.1067|80.0970
Poonamallee|13.0473|80.0945|poonamalle
Thiruverkadu|13.0840|80.1220
Redhills|13.1900|80.1900|red hills
Manali|13.1650|80.2600
Tambaram|12.9249|80.1000
Chromepet|12.9516|80.1462
Pallavaram|12.9675|80.1491
Guduvanchery|12.8456|80.0600
Chengalpattu|12.6819|79.9888|chengalpet,chengalpet
Maraimalai Nagar|12.7930|80.0250
Mahabalipuram|12.6269|80.1927|mamallapuram
Madurantakam|12.5070|79.8940
Kanchipuram|12.8342|79.7036|kanchi,kancheepuram
Sriperumbudur|12.9677|79.9419
Walajabad|12.7830|79.8330
Uthiramerur|12.6180|79.7540
Kundrathur|12.9980|80.0980
Tiruvallur|13.1431|79.9086|thiruvallur
Ponneri|13.3350|80.1930
Gummidipoondi|13.4080|80.1090
Tiruttani|13.1810|79.6100|thiruthani
Uthukottai|13.3200|79.8750
Pallipattu|13.3800|79.6600
Minjur|13.2760|80.2610
Vellore|12.9165|79.1325
Katpadi|12.9710|79.1540
Gudiyatham|12.9440|78.8720|gudiyattam
Pernambut|12.9400|78.7270
Ranipet|12.9272|79.3333|ranipettai
Arakkonam|13.0840|79.6700
Walajapet|12.9230|79.3680|wallajah
Arcot|12.9050|79.3190
Sholinghur|13.1170|79.4220
Tirupathur|12.4950|78.5730|tirupattur,thirupathur
Vaniyambadi|12.6830|78.6200
Ambur|12.7900|78.7160
Jolarpet|12.5740|78.5830
Krishnagiri|12.5186|78.2137
Hosur|12.7409|77.8253
Denkanikottai|12.5280|77.7930
Pochampalli|12.3500|78.3670
Uthangarai|12.2620|78.5360
Bargur|12.5430|78.3620
Shoolagiri|12.6670|78.0350
Dharmapuri|12.1211|78.1582
Harur|12.0510|78.4780
Palacode|12.3040|78.0720
Pennagaram|12.1330|77.8970
Pappireddipatti|11.9560|78.3360
Hogenakkal|12.1170|77.7770
Tiruvannamalai|12.2253|79.0747|thiruvannamalai,tiruvanamalai
Arani|12.6680|79.2830
Polur|12.5120|79.1270
Cheyyar|12.6600|79.5430
Vandavasi|12.5070|79.6120
Chengam|12.3060|78.7900
Villupuram|11.9401|79.4861|viluppuram
Tindivanam|12.2330|79.6540
Gingee|12.2530|79.4170|senji
Marakkanam|12.1960|79.9440
Thirukoilur|11.9600|79.2030|tirukoilur
Vikravandi|11.9970|79.5560
Auroville|12.0050|79.8100
Kallakurichi|11.7384|78.9639
Sankarapuram|11.8860|79.0910
Chinnasalem|11.6420|78.8640
Ulundurpet|11.6890|79.2960
Cuddalore|11.7480|79.7714|kadalur
Chidambaram|11.3993|79.6914
Neyveli|11.5430|79.4800
Virudhachalam|11.5190|79.3240|vridhachalam
Panruti|11.7710|79.5500
Kurinjipadi|11.5560|79.5920
Vadalur|11.5980|79.5300
Bhuvanagiri|11.4430|79.6490
Kattumannarkoil|11.2840|79.5430
Parangipettai|11.4950|79.7640|porto novo
Pondicherry|11.9416|79.8083|puducherry,pondy,pondicheri
Karaikal|10.9254|79.8380
Ozhukarai|11.9500|79.7600
Salem|11.6643|78.1460
Attur|11.5930|78.5990
Mettur|11.7870|77.8010
Omalur|11.7360|78.0450
Edappadi|11.5870|77.8370
Sankari|11.4750|77.8690
Vazhapadi|11.6610|78.4000
Yercaud|11.7750|78.2090
Mecheri|11.8340|77.8480
Namakkal|11.2189|78.1677
Rasipuram|11.4600|78.1750
Tiruchengode|11.3830|77.8940|thiruchengode
Paramathi Velur|11.1130|78.0160|paramathi
Kumarapalayam|11.4450|77.7000|komarapalayam
Sendamangalam|11.2650|78.2430
Erode|11.3410|77.7172
Gobichettipalayam|11.4530|77.4430|gobi,gobichettipalayam
Bhavani|11.4450|77.6810
Perundurai|11.2750|77.5800
Sathyamangalam|11.5050|77.2380|sathy
Anthiyur|11.5750|77.5900
Kodumudi|11.0760|77.8820
Chennimalai|11.1780|77.6040
Tiruppur|11.1085|77.3411|tirupur,thiruppur
Avinashi|11.1930|77.2680
Palladam|10.9910|77.2870
Dharapuram|10.7380|77.5170
Udumalaipettai|10.5880|77.2480|udumalpet
Kangeyam|11.0050|77.5610|kangayam
Vellakoil|11.0780|77.7220
Madathukulam|10.5650|77.3300
Coimbatore|11.0168|76.9558|kovai,coimbatur,singanallur,peelamedu,gandhipuram,saibaba colony,ganapathy
Pollachi|10.6609|77.0048
Mettupalayam|11.2995|76.9400
Valparai|10.3270|76.9510
Sulur|11.0230|77.1290
Annur|11.2330|77.1060
Kinathukadavu|10.8230|77.0190
Udhagamandalam|11.4102|76.6950|ooty,ootacamund,nilgiris
Coonoor|11.3530|76.7959|conoor
Kotagiri|11.4210|76.8610
Gudalur|11.5020|76.4920
Karur|10.9601|78.0766
Kulithalai|10.9330|78.4150
Aravakurichi|10.7820|77.9610
Krishnarayapuram|10.9540|78.2970
Tiruchirappalli|10.7905|78.7047|trichy,tiruchi,trichirapalli,tiruchirapalli,thiruchirapalli,trichinopoly
Srirangam|10.8630|78.6930
Lalgudi|10.8710|78.8180
Manapparai|10.6080|78.4260|manaparai
Musiri|10.9540|78.4440
Thuraiyur|11.1450|78.5990|turaiyur
Thiruverumbur|10.7540|78.8040
Manachanallur|10.9370|78.6260
Samayapuram|10.9230|78.7320
Perambalur|11.2342|78.8808
Kunnam|11.1850|79.0260
Veppanthattai|11.3000|78.9500
Ariyalur|11.1401|79.0786
Jayankondam|11.2133|79.3633
Udayarpalayam|11.1950|79.2760
Pudukkottai|10.3833|78.8001|pudukottai,pudukkotai
Aranthangi|10.1700|78.9900
Alangudi|10.3600|78.9700
Gandarvakottai|10.5700|78.9400
Illuppur|10.5160|78.6290
Ponnamaravathi|10.2730|78.5400
Karambakudi|10.4210|79.1560
Viralimalai|10.6050|78.5440
Avudaiyarkoil|10.0090|79.0830
Thanjavur|10.7870|79.1378|tanjore
Kumbakonam|10.9617|79.3881
Pattukkottai|10.4230|79.3190|pattukottai
Papanasam|10.9230|79.2720
Orathanadu|10.6200|79.2650
Peravurani|10.2960|79.2020
Thiruvaiyaru|10.8830|79.1040
Thiruvidaimarudur|10.9990|79.4500
Budalur|10.7870|79.0260
Adirampattinam|10.3400|79.3790
Tiruvarur|10.7661|79.6344|thiruvarur
Mannargudi|10.6660|79.4520
Thiruthuraipoondi|10.5290|79.6400
Nannilam|10.8770|79.6050
Needamangalam|10.7670|79.4170
Muthupet|10.3910|79.5110
Mayiladuthurai|11.1018|79.6550|mayavaram
Sirkazhi|11.2390|79.7360|sirkali
Tharangambadi|11.0260|79.8530|tranquebar
Poompuhar|11.1460|79.8530
Nagapattinam|10.7672|79.8449|nagai
Vedaranyam|10.3720|79.8510
Velankanni|10.6810|79.8440|velankanni
Kilvelur|10.7610|79.7500
Dindigul|10.3673|77.9803
Palani|10.4500|77.5200|pazhani
Kodaikanal|10.2381|77.4892|kodai
Oddanchatram|10.4800|77.7500
Vedasandur|10.5300|77.9500
Natham|10.2230|78.2370
Nilakottai|10.1670|77.8500
Batlagundu|10.1650|77.7550|vathalagundu
Madurai|9.9252|78.1198
Melur|10.0320|78.3370
Thirumangalam|9.8230|77.9890
Usilampatti|9.9690|77.7870
Vadipatti|10.0830|77.9420
Peraiyur|9.7340|77.7900
Tirupparankundram|9.8800|78.0700|thiruparankundram
Alanganallur|10.0480|78.0880
Sholavandan|10.0170|77.9500
Theni|10.0104|77.4768
Periyakulam|10.1200|77.5440
Bodinayakanur|10.0110|77.3480|bodi
Cumbum|9.7350|77.2820
Chinnamanur|9.8400|77.3830
Uthamapalayam|9.8100|77.3300
Andipatti|9.9970|77.6190
Sivaganga|9.8433|78.4809|sivagangai,sivagangai
Karaikudi|10.0661|78.7800|karaikkudi,karaikuddi,karaikudi
Devakottai|9.9440|78.8230|thevakottai
Manamadurai|9.6870|78.4580
Tiruppattur Sivaganga|10.1260|78.5190|tiruppathur
Singampunari|10.0050|78.5250
Ilayangudi|9.5970|78.6310
Kallal|9.8720|78.7000
Kottaiyur|10.0860|78.8100
Nattarasankottai|9.9330|78.6510
Pallathur|10.0990|78.7740
Kanadukathan|10.0830|78.8000
Ramanathapuram|9.3639|78.8395|ramnad
Rameswaram|9.2876|79.3129|rameshwaram
Paramakudi|9.5420|78.5910
Mudukulathur|9.3410|78.5100
Kamuthi|9.4060|78.3720
Keezhakarai|9.2330|78.7870|kilakarai
Thondi|9.7380|79.0200
Virudhunagar|9.5680|77.9624
Sivakasi|9.4533|77.8024
Rajapalayam|9.4528|77.5546
Aruppukkottai|9.5120|78.0970|aruppukottai
Srivilliputhur|9.5120|77.6330
Sattur|9.3570|77.9250
Tiruchuli|9.5000|78.2260
Kariapatti|9.6520|78.0970
Thoothukudi|8.7642|78.1348|tuticorin,thoothukkudi
Kovilpatti|9.1740|77.8690
Tiruchendur|8.4950|78.1210|thiruchendur
Srivaikuntam|8.6300|77.9120
Ettayapuram|9.1510|77.9890
Sathankulam|8.4420|77.9190
Vilathikulam|9.1410|78.1560
Kayalpattinam|8.5690|78.1170
Ottapidaram|8.9500|78.0100
Eral|8.6280|78.0200
Udangudi|8.4310|78.0330
Tirunelveli|8.7139|77.7567|nellai,thirunelveli,tinnevelly
Palayamkottai|8.7270|77.7390|palayamcottai
Ambasamudram|8.7100|77.4520
Nanguneri|8.4930|77.6580
Radhapuram|8.2930|77.6430
Cheranmahadevi|8.6860|77.5680
Valliyur|8.3820|77.6180
Vikramasingapuram|8.7270|77.4380
Tenkasi|8.9594|77.3152
Sankarankovil|9.1720|77.5430
Kadayanallur|9.0830|77.3420
Shencottai|8.9770|77.2450|sengottai
Puliyangudi|9.1700|77.3960
Courtallam|8.9330|77.2740|kutralam
Alangulam|8.8640|77.4980
Sivagiri|9.3440|77.4280
Vasudevanallur|9.2000|77.4300
Nagercoil|8.1833|77.4119
Kanyakumari|8.0883|77.5385|kanniyakumari,cape comorin
Marthandam|8.3070|77.2210
Colachel|8.1770|77.2570
Thuckalay|8.2570|77.3000
Padmanabhapuram|8.2480|77.3290
Kuzhithurai|8.3200|77.1930
Bengaluru|12.9716|77.5946|bangalore,bangalore urban
Tirupati|13.6288|79.4192
Thiruvananthapuram|8.5241|76.9366|trivandrum
Kochi|9.9312|76.2673|cochin,ernakulam
Palakkad|10.7867|76.6548|palghat
Hyderabad|17.3850|78.4867
Mumbai|19.0760|72.8777|bombay
Delhi|28.6139|77.2090|new delhi
Singapore|1.3521|103.8198
Dubai|25.2048|55.2708
`;


// Tamil spellings (match is by place name; endings like "-இல்" or "மாவட்டம்" are ignored)
const TAMIL = {
  Chennai: "சென்னை", Kanchipuram: "காஞ்சிபுரம்,காஞ்சீபுரம்", Chengalpattu: "செங்கல்பட்டு,செங்கற்பட்டு", Tiruvallur: "திருவள்ளூர்", Vellore: "வேலூர்",
  Ranipet: "ராணிப்பேட்டை,இராணிப்பேட்டை", Tirupathur: "திருப்பத்தூர்", Krishnagiri: "கிருஷ்ணகிரி", Hosur: "ஓசூர்,ஹோசூர்", Dharmapuri: "தருமபுரி,தர்மபுரி",
  Tiruvannamalai: "திருவண்ணாமலை", Villupuram: "விழுப்புரம்", Kallakurichi: "கள்ளக்குறிச்சி", Cuddalore: "கடலூர்", Chidambaram: "சிதம்பரம்",
  Pondicherry: "புதுச்சேரி,பாண்டிச்சேரி,புதுவை", Karaikal: "காரைக்கால்", Salem: "சேலம்", Namakkal: "நாமக்கல்", Erode: "ஈரோடு",
  Tiruppur: "திருப்பூர்", Coimbatore: "கோயம்புத்தூர்,கோவை", Udhagamandalam: "நீலகிரி,உதகமண்டலம்,ஊட்டி", Karur: "கரூர்",
  Tiruchirappalli: "திருச்சிராப்பள்ளி,திருச்சி", Perambalur: "பெரம்பலூர்", Ariyalur: "அரியலூர்", Pudukkottai: "புதுக்கோட்டை",
  Thanjavur: "தஞ்சாவூர்,தஞ்சை", Tiruvarur: "திருவாரூர்", Nagapattinam: "நாகப்பட்டினம்,நாகை", Mayiladuthurai: "மயிலாடுதுறை",
  Kumbakonam: "கும்பகோணம்", Dindigul: "திண்டுக்கல்", Madurai: "மதுரை", Theni: "தேனி", Sivaganga: "சிவகங்கை", Karaikudi: "காரைக்குடி",
  Ramanathapuram: "இராமநாதபுரம்,ராமநாதபுரம்", Rameswaram: "ராமேஸ்வரம்,இராமேஸ்வரம்", Virudhunagar: "விருதுநகர்", Sivakasi: "சிவகாசி",
  Thoothukudi: "தூத்துக்குடி", Tirunelveli: "திருநெல்வேலி,நெல்லை", Tenkasi: "தென்காசி", Kanyakumari: "கன்னியாகுமரி", Nagercoil: "நாகர்கோவில்",
  Rajapalayam: "ராஜபாளையம்,இராஜபாளையம்", Pollachi: "பொள்ளாச்சி", Palani: "பழனி", Arakkonam: "அரக்கோணம்", Ambur: "ஆம்பூர்", Vaniyambadi: "வாணியம்பாடி",
  Tindivanam: "திண்டிவனம்", Neyveli: "நெய்வேலி", Attur: "ஆத்தூர்", Mettur: "மேட்டூர்", Bhavani: "பவானி", Gobichettipalayam: "கோபிசெட்டிபாளையம்,கோபி",
  Pattukkottai: "பட்டுக்கோட்டை", Mannargudi: "மன்னார்குடி", Kovilpatti: "கோவில்பட்டி", Aruppukkottai: "அருப்புக்கோட்டை", Devakottai: "தேவகோட்டை",
  Paramakudi: "பரமக்குடி", Kodaikanal: "கொடைக்கானல்", Udumalaipettai: "உடுமலைப்பேட்டை", Bengaluru: "பெங்களூரு,பெங்களூர்", Tiruchendur: "திருச்செந்தூர்",
  Srivilliputhur: "ஸ்ரீவில்லிபுத்தூர்,ஸ்ரீவில்லிபுத்தூர", Sankarankovil: "சங்கரன்கோவில்", Manamadurai: "மானாமதுரை", Melur: "மேலூர்", Usilampatti: "உசிலம்பட்டி",
  Tiruchengode: "திருச்செங்கோடு", Rasipuram: "ராசிபுரம்", Sathyamangalam: "சத்தியமங்கலம்", Dharapuram: "தாராபுரம்", Palladam: "பல்லடம்", Mettupalayam: "மேட்டுப்பாளையம்",
  Coonoor: "குன்னூர்", Cheyyar: "செய்யாறு", Arani: "ஆரணி", Polur: "போளூர்", Gingee: "செஞ்சி", Panruti: "பண்ருட்டி", Virudhachalam: "விருத்தாசலம்",
  Sirkazhi: "சீர்காழி", Lalgudi: "லால்குடி", Musiri: "முசிறி", Manapparai: "மணப்பாறை", Aranthangi: "அறந்தாங்கி", Bodinayakanur: "போடிநாயக்கனூர்",
  Cumbum: "கம்பம்", Periyakulam: "பெரியகுளம்", Srirangam: "ஸ்ரீரங்கம்,ஶ்ரீரங்கம்", Avadi: "ஆவடி", Tambaram: "தாம்பரம்", Ambattur: "அம்பத்தூர்",
  Hyderabad: "ஹைதராபாத்", Mumbai: "மும்பை", Delhi: "டெல்லி", Singapore: "சிங்கப்பூர்", Dubai: "துபாய்", Tirupati: "திருப்பதி",
};

// phonetic-ish key so spelling variants meet: Karaikkudi=Karaikudi, Thirunelveli=Tirunelveli, Pazhani=Palani ...
const TA = /[\u0B80-\u0BFF]/;
export const norm = (s) => {
  if (TA.test(String(s))) return String(s).replace(/மாவட்டம்|மாவட்ட/g, "").replace(/[^\u0B80-\u0BFF]/g, "");   // Tamil: keep the letters as they are
  let t = String(s || "").toLowerCase().replace(/[^a-z]/g, "");
  t = t.replace(/zh/g, "l").replace(/th/g, "t").replace(/dh/g, "d").replace(/bh/g, "b").replace(/kh/g, "k").replace(/gh/g, "g").replace(/ph/g, "p")
    .replace(/ee/g, "i").replace(/oo/g, "u").replace(/aa/g, "a").replace(/w/g, "v").replace(/y$/, "i").replace(/(.)\1+/g, "$1");
  return t;
};

export const CITIES = RAW.trim().split("\n").map((ln) => {
  const [name, lat, lng, al] = ln.split("|");
  const raw = [name, ...(al ? al.split(",") : []), ...(TAMIL[name] ? TAMIL[name].split(",") : [])];
  return { name, lat: Number(lat), lng: Number(lng), raw, keys: raw.map(norm).filter(Boolean) };
});
const INDEX = new Map();
CITIES.forEach((c) => c.keys.forEach((k) => { if (!INDEX.has(k)) INDEX.set(k, c); }));

const lev1 = (a, b) => {   // true when a and b differ by at most one letter
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, miss = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    miss++; if (miss > 1) return false;
    if (a.length > b.length) i++; else if (a.length < b.length) j++; else { i++; j++; }
  }
  return miss + (a.length - i) + (b.length - j) <= 1;
};

// "Karaikudi, Sivagangai"  /  "Near Salem bus stand, Tamil Nadu"  /  "Kovai"  ->  { name, lat, lng } or null
export function matchCity(text) {
  const t = String(text || "").toLowerCase();
  if (!t.trim()) return null;
  const parts = t.split(/[,;/()\-|]+/).map((x) => x.trim()).filter(Boolean);
  for (const part of parts) { const hit = INDEX.get(norm(part)); if (hit) return hit; }          // whole segment = a place
  const words = t.replace(/[^a-z\u0B80-\u0BFF\s]/g, " ").split(/\s+/).filter(Boolean);
  for (let n = 3; n >= 1; n--) {                                                                  // 1-3 word runs inside a longer text
    for (let i = 0; i + n <= words.length; i++) { const hit = INDEX.get(norm(words.slice(i, i + n).join(""))); if (hit) return hit; }
  }
  for (const w of words) {                                                                        // Tamil with an ending: கடலூரில் -> கடலூர்
    if (!TA.test(w)) continue;
    let best = null;
    for (const c of CITIES) for (const ck of c.keys) if (TA.test(ck) && ck.length >= 3 && w.startsWith(ck.replace(/்$/, "")) && (!best || ck.length > best.l)) best = { c, l: ck.length };
    if (best) return best.c;
  }
  for (const w of words) {                                                                        // one-letter spelling slips
    if (TA.test(w)) continue;
    const k = norm(w);
    if (k.length < 6) continue;
    for (const c of CITIES) if (c.keys.some((ck) => ck.length >= 6 && lev1(k, ck))) return c;
  }
  return null;
}

const rad = (x) => (x * Math.PI) / 180;
export function distanceKm(a, b) {
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}
// compass bearing in radians, 0 = north, clockwise
export function bearing(a, b) {
  const y = Math.sin(rad(b.lng - a.lng)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lng - a.lng));
  return Math.atan2(y, x);
}
// nearest known place to a GPS point
export function nearestCity(lat, lng) {
  let best = null;
  for (const c of CITIES) { const d = distanceKm({ lat, lng }, c); if (!best || d < best.d) best = { c, d }; }
  return best ? best.c : null;
}

// Search keyword -> every spelling worth trying: "Kovai" -> ["Kovai","Coimbatore","கோயம்புத்தூர்","கோவை", ...]
export function placeVariants(text) {
  const t = String(text || "").trim();
  if (!t) return [];
  const c = matchCity(t);
  if (!c) return [t];
  const tamil = c.raw.filter((x) => TA.test(x));
  const latin = c.raw.filter((x) => !TA.test(x));
  return [...new Set([t, c.name, ...tamil, ...latin])];
}

// Searching a small town should also find people from the towns / district around it.
// "Karaikudi" -> nearest known places within `radiusKm` (nearest first, at most `max`), each with its other spellings.
export function nearbyPlaceTerms(text, radiusKm = 50, max = 8) {
  const c = matchCity(String(text || ""));
  if (!c) return [];
  const near = CITIES.filter((x) => x !== c && distanceKm(c, x) <= radiusKm)
    .sort((a, b) => distanceKm(c, a) - distanceKm(c, b)).slice(0, max);
  return [...new Set(near.flatMap((x) => [x.name, ...x.raw.filter((r) => TA.test(r))]))];
}
