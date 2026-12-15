import { ImageLink } from "@/app/ImageLink";
import { notFound } from "next/navigation";
import { DocsBody, DocsDescription, DocsPage, DocsTitle } from "fumadocs-ui/page";
import defaultMdxComponents from "fumadocs-ui/mdx";
import { source } from "@/lib/source";

type Props = { params: Promise<{ slug?: string[] }> };
export const dynamicParams = false;
export function generateStaticParams() {
  return source.generateParams();
}

async function getGuide({ params }: Props) {
  return source.getPage((await params).slug) ?? notFound();
}

export async function generateMetadata(props: Props) {
  const page = await getGuide(props);
  return {
    title: page.data.title,
    description: page.data.description,
    alternates: { canonical: page.url + "/" },
  };
}

export default async function Page(props: Props) {
  const { data } = await getGuide(props);
  const Content = data.body;
  return (
    <DocsPage toc={data.toc}>
      <DocsTitle>{data.title}</DocsTitle>
      <DocsDescription>{data.description}</DocsDescription>
      <DocsBody>
        <Content
          components={{
            ...defaultMdxComponents,
            img: ({ src, alt }) => {
              const image = (
                <img className="guide-shot" src={src} alt={alt} loading="lazy" decoding="async" />
              );
              return typeof src === "string" &&
                (src.startsWith("/screenshots/") || src.startsWith("/illustrations/")) ? (
                <ImageLink src={src} label={alt ?? "Echo"}>
                  {image}
                </ImageLink>
              ) : (
                image
              );
            },
          }}
        />
      </DocsBody>
    </DocsPage>
  );
}
