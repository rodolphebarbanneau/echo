import { Maximize2, type LucideIcon } from "lucide-react";

import { ImageLink } from "./ImageLink";

type Slide = [file: string, label: string, icon: LucideIcon, alt: string, caption: string];

// The same native selection drives the tab, image and caption, even without JS.
export function ProductTour({
  title,
  name,
  slides,
}: {
  title: string;
  name: string;
  slides: Slide[];
}) {
  return (
    <fieldset className="tour" data-tour={name}>
      <legend className="visually-hidden">{title}</legend>
      {slides.map(([file, label, Icon, alt, caption], index) => {
        const id = name + "-" + file;
        const src = "/screenshots/" + file + ".webp";
        const preload = name === "overview" && index === 0;
        return (
          <div key={id} className="slide">
            <input
              type="radio"
              className="visually-hidden"
              defaultChecked={!index}
              id={id}
              name={name}
              aria-describedby={id + "-caption"}
            />
            <label htmlFor={id}>
              <Icon size={15} aria-hidden />
              {label}
            </label>
            <figure>
              <ImageLink src={src} className="frame" label={label}>
                <img
                  src={src}
                  srcSet={"/responsive/" + file + ".webp 800w, " + src + " 2880w"}
                  sizes="(max-width: 760px) 94vw, (max-width: 1240px) 92vw, 1176px"
                  width={2880}
                  height={1800}
                  alt={alt}
                  loading={preload ? "eager" : "lazy"}
                  fetchPriority={preload ? "high" : "auto"}
                />
                <span className="expand">
                  <Maximize2 size={15} aria-hidden />
                </span>
              </ImageLink>
              <figcaption id={id + "-caption"}>{caption}</figcaption>
            </figure>
          </div>
        );
      })}
    </fieldset>
  );
}
