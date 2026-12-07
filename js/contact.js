import { brandName, mountUiGear, t } from "./i18n.js";

function paint() {
  document.title = `${t("contact")} — ${brandName()}`;
}

mountUiGear();
paint();
document.addEventListener("lsb:ui-lang", paint);
