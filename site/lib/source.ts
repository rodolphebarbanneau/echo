import { loader } from "fumadocs-core/source";
import { defineDocs } from "fumadocs-mdx/macro";

const guides = defineDocs({ dir: "../docs", docs: { async: false, files: ["**/*.mdx"] } });
export const source = loader({ baseUrl: "/docs", source: guides.toFumadocsSource() });
