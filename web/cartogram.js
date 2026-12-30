/* An original schematic of five fictional lanes. Geometry is illustrative. */
const laneMap = (() => {
  const geometry = {
    W04: [186, 94, 24, 66, "M365 143H324Q314 143 307 136L272 101Q265 94 255 94H186"],
    N01: [344, 45, 364, 18, "M376 144V107Q376 97 369 90L351 72Q344 65 344 55V45"],
    E02: [571, 99, 590, 72, "M384 143H433Q443 143 450 136L480 106Q487 99 497 99H571"],
    S05: [231, 236, 69, 211, "M365 157H345Q334 157 327 164L262 229Q255 236 245 236H231"],
    C03: [526, 232, 546, 205, "M388 157H412Q422 157 429 164L490 225Q497 232 507 232H526"],
  };
  const streets = [
    "M-20 186H114L223 77V-20M58 316L280 94V-20M120 306L322 104V-20",
    "M-20 269H60L201 128H289M-20 244H51L193 102V-20M-20 39H126L175-10",
    "M0 219H105L220 334M343 320V245L411 177H557L676 310",
    "M715 330L517 115H479L399 195H290L130 30H-10M10-15L215 193H419L595 371",
    "M531 343L414 215H330L298 247V330M357-10V67L403 113H529L626 16V-10",
    "M451-20V71L488 108M434-15V64L476 106M721-10L610 101V196L757 340",
    "M784 12L640 156V204M766 220L723 177H514L445 246V315M795 145H664L590 72V-20",
    "M681-20L589 72H542L450-22M499-7V137L741 137M269 314V257L458 68H567L666-20",
    "M764 254H729L537 62M24-20L270 225H354L420 292V315M97-20L218 102H358L405 149H750",
    "M-20 149H76L207 18H320M117 321L312 126H380L478 28H537L610 101H772",
    "M11 318L216 113M139 0L232 93H299L372 166L493 45H803",
  ];
  const terrain = `
    <defs>
      <pattern id="blocks" patternUnits="userSpaceOnUse" width="51" height="33" patternTransform="rotate(-25)">
        <path d="M0 0H51M0 15H51M0 0V33M19 0V33M41 0V15" stroke="#fff" stroke-width="1.8" fill="none"/>
      </pattern>
      <pattern id="sidewalks" patternUnits="userSpaceOnUse" width="42" height="48">
        <path d="M0 0H42M0 24H42M26 0V48M0 0V48M13 0V24M9 24V48" fill="none" stroke="#fff" stroke-width="2"/>
      </pattern>
      <path id="riverPath" d="M550-30Q588 32 537 60T552 139Q579 164 554 188T450 233Q405 245 418 266T445 328"/>
      <path id="roads" d="${streets.join(" ")}"/>
    </defs>
    <g aria-hidden="true">
      <rect width="760" height="300" fill="#eeede6"/>
      <path d="M-10 330V107L120-10H305V94L122 310ZM606 312L472 175L512 98L629-20H772V311Z" fill="#e8e8df"/>
      <rect width="760" height="300" fill="url(#sidewalks)" opacity=".48"/>
      <path d="M295-20V103L86 313H-10V-20ZM609-12L479 124L656 301H770V-12Z" fill="#eeede6"/>
      <path d="M295-20V103L86 313H-10V-20ZM609-12L479 124L656 301H770V-12Z" fill="url(#blocks)" opacity=".69"/>
      <path d="M-10 30L70-12L130 24L97 53L10 65ZM670 263H760V300H697ZM249 166L288 126L314 152L278 190ZM431 201L487 145L525 181L452 219ZM530 0L596 0V32L573 62L551 50Z" fill="#d8dfce"/>
      <use href="#riverPath" fill="none" stroke="#f6f5ed" stroke-width="28"/>
      <use href="#riverPath" fill="none" stroke="#c4d8db" stroke-width="23"/>
      <use href="#roads" stroke="#dad9ce" stroke-width="4.2" fill="none" opacity=".7"/>
      <use href="#roads" stroke="#fffefa" stroke-width="2.8" fill="none"/>
      <g transform="translate(30 264)">
        <path d="M0 8L5-10L10 8L5 5Z" fill="#69726d"/>
        <text x="1" y="-15" font-size="11" font-weight="600" fill="#69726d">N</text>
      </g>
    </g>`;

  function point(lane, name, stats, selected) {
    const [x, y, lx, ly, path] = geometry[lane];
    const active = selected === lane;
    const dimmed = selected && !active ? " dim" : "";
    return `<g class="pin${dimmed}" data-lane="${lane}" role="button" tabindex="0"
       aria-pressed="${active}" aria-label="${name}, ${stats.total} parcels, ${stats.held} held">
      <path d="${path}" fill="none" stroke="transparent" stroke-width="24"/>
      <path d="${path}" fill="none" stroke="white" stroke-width="7"/>
      <path d="${path}" fill="none" class="rail" stroke-width="3.2"/>
      <circle cx="${x}" cy="${y}" r="13" class="halo"/>
      <circle cx="${x}" cy="${y}" r="6.4" fill="white" class="station" stroke-width="3.2"/>
      <g transform="translate(${lx},${ly})">
        <rect class="tag" width="142" height="51" rx="6"/>
        <text x="10" y="20" class="laneName">${name}</text>
        <text x="131" y="19" class="laneCode" text-anchor="end">${lane}</text>
        <text x="10" y="39" class="laneCount">${stats.total.toLocaleString("en-US")} · ${stats.held.toLocaleString("en-US")} held</text>
      </g>
    </g>`;
  }
  return (lanes, stats, selected) => `
    <svg class="cartogram" viewBox="0 0 760 300" role="group" aria-label="Schematic lanes from the central depot">
      ${terrain}
      ${Object.keys(geometry).map(key => point(key,lanes[key][0],stats[key],selected)).join("")}
      <g transform="translate(376 150)" aria-hidden="true">
        <rect x="-23" y="-23" width="46" height="46" fill="#252e2c" rx="12" stroke="#fff" stroke-width="3"/>
        <path d="M-12 10V-5L0-12L12-5V10H-12M-7 10V-3H7V10M-6 2H6M-6 6H6"
              stroke="white" stroke-width="1.8" fill="none" stroke-linejoin="round"/>
        <text y="42" text-anchor="middle" class="hubLabel">CENTRAL DEPOT</text>
      </g>
    </svg>`;
})();
