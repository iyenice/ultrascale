import React from "react";

const LogoSVG = ({ ...rest }) => {
  return (
    <svg viewBox="0 0 256 256" fill="none" xmlns="http://www.w3.org/2000/svg" {...rest}>
      <defs><linearGradient id="su_g" x1="0" y1="256" x2="256" y2="0" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="#0E3B43"/><stop offset="1" stopColor="#14606B"/></linearGradient></defs>
<rect width="256" height="256" rx="58" fill="url(#su_g)"/>
<path d="M56 196 L128 136 L200 196" stroke="#2DD4BF" strokeOpacity="0.45" strokeWidth="22" strokeLinecap="round" strokeLinejoin="round" fill="none"/>
<path d="M56 148 L128 88 L200 148" stroke="#5EEAD4" strokeOpacity="0.75" strokeWidth="22" strokeLinecap="round" strokeLinejoin="round" fill="none"/>
<path d="M56 100 L128 40 L200 100" stroke="#F0FDFA" strokeWidth="22" strokeLinecap="round" strokeLinejoin="round" fill="none"/>
    </svg>
  );
};

export default LogoSVG;
