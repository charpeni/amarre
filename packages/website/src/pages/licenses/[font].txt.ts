import spectral from "../../../../../licenses/Spectral-OFL.txt?raw";
import sourceSans from "../../../../../licenses/Source-Sans-3-OFL.txt?raw";

export function getStaticPaths() {
  return [
    { params: { font: "Spectral-OFL" }, props: { license: spectral } },
    { params: { font: "Source-Sans-3-OFL" }, props: { license: sourceSans } },
  ];
}

export function GET({ props }: { props: { license: string } }) {
  return new Response(props.license, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
}
