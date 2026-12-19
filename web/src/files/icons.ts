import {BibOutline, CodeOutline, FileOutline, ImageOutline, TableOutline} from "../ui/icons";

// Icons follow Overleaf's file tree, which picks them by extension.
export function fileIcon(path:string){
    if(/\.(png|pdf|jpe?g|gif)$/i.test(path))return ImageOutline;
    if(/\.(csv|xlsx?)$/i.test(path))return TableOutline;
    if(/\.(py|r)$/i.test(path))return CodeOutline;
    return /\.bib$/i.test(path)?BibOutline:FileOutline;
}
