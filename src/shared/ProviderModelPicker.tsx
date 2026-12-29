import {useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject} from 'react';
import {Link} from 'react-router-dom';
import {
  ArrowSquareOut,
  CaretDown,
  Check,
  DownloadSimple,
  MagnifyingGlass,
  SpinnerGap,
  UserSwitch,
} from '@phosphor-icons/react';
import {
  BOT_PROVIDER_IDS,
  isBotProviderId,
  normalizeBotEffortLevel,
  type BotEffortLevel,
  type BotModelCapability,
  type BotProviderAccountInfo,
  type BotProviderId,
  type BotProviderSummary,
} from '../bot-desktop-bridge';
import {
  DEFAULT_PROVIDER_MODELS,
  EFFORT_LABELS,
  PROVIDER_META,
  findProviderModel,
  resolveSwitchedEffort,
} from '../bot-models';
import {botDesktopClient} from './bot-desktop-client';
import {
  computePopoverHorizontalLayout,
  resolvePickerModelSelection,
  type ModelPickerPreference,
  type ProviderModelPickerChange,
} from './provider-model-picker-state';

export type {ProviderModelPickerChange};

function usePopoverClamp(
  open: boolean,
  anchorRef: RefObject<HTMLElement | null>,
  popoverRef: RefObject<HTMLDivElement | null>,
  align: 'left' | 'right',
) {
  useLayoutEffect(() => {
    if (!open) return;
    const apply = () => {
      const popover = popoverRef.current;
      const anchor = anchorRef.current;
      if (!popover || !anchor) return;
      popover.style.maxWidth = '';
      popover.style.transform = '';

      const vw = window.innerWidth;
      let boundsLeft = 12;
      let boundsRight = vw - 12;
      let parent = anchor.parentElement;
      while (parent && parent !== document.body && parent !== document.documentElement) {
        const ox = getComputedStyle(parent).overflowX;
        if (ox === 'hidden' || ox === 'clip' || ox === 'auto' || ox === 'scroll') {
          const r = parent.getBoundingClientRect();
          if (r.width >= 200) {
            boundsLeft = Math.max(boundsLeft, r.left + 8);
            boundsRight = Math.min(boundsRight, r.right - 8);
          }
        }
        parent = parent.parentElement;
      }

      const rect = popover.getBoundingClientRect();
      const {maxWidth, shiftX} = computePopoverHorizontalLayout({
        rect: {left: rect.left, right: rect.right},
        boundsLeft,
        boundsRight,
        align,
      });
      popover.style.maxWidth = `${maxWidth}px`;
      popover.style.transform = shiftX !== 0 ? `translateX(${shiftX}px)` : '';
    };

    apply();
    window.addEventListener('resize', apply);
    return () => {
      window.removeEventListener('resize', apply);
    };
  }, [open, anchorRef, popoverRef, align]);
}

const COPILOT_MODEL_STORAGE_KEY = 'trade-kit:copilot-model:v1';

export type CopilotModelPreference = ModelPickerPreference;

export function ProviderBrandIcon({provider, size = 16}: {provider: BotProviderId; size?: number}) {
  const uid = useId().replace(/:/g, '');
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    className: `vela-provider-icon is-${provider}`,
    'aria-hidden': true as const,
  };
  switch (provider) {
    case 'codex':
      return (
        <svg {...common} fill="currentColor" fillRule="evenodd">
          <path d="M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z"/>
        </svg>
      );
    case 'antigravity': {
      const m = `${uid}-m`;
      const f = (n: number) => `${uid}-f${n}`;
      return (
        <svg {...common} fill="none">
          <mask height="23" id={m} maskUnits="userSpaceOnUse" width="24" x="0" y="1">
            <path d="M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z" fill="#fff"/>
          </mask>
          <g mask={`url(#${m})`}>
            <g filter={`url(#${f(1)})`}><path d="M-1.018-3.992c-.408 3.591 2.686 6.89 6.91 7.37 4.225.48 7.98-2.043 8.387-5.633.408-3.59-2.686-6.89-6.91-7.37-4.225-.479-7.98 2.043-8.387 5.633z" fill="#FFE432"/></g>
            <g filter={`url(#${f(2)})`}><path d="M15.269 7.747c1.058 4.557 5.691 7.374 10.348 6.293 4.657-1.082 7.575-5.653 6.516-10.21-1.058-4.556-5.691-7.374-10.348-6.292-4.657 1.082-7.575 5.653-6.516 10.21z" fill="#FC413D"/></g>
            <g filter={`url(#${f(3)})`}><path d="M-12.443 10.804c1.338 4.703 7.36 7.11 13.453 5.378 6.092-1.733 9.947-6.95 8.61-11.652C8.282-.173 2.26-2.58-3.833-.848-9.925.884-13.78 6.1-12.443 10.804z" fill="#00B95C"/></g>
            <g filter={`url(#${f(4)})`}><path d="M-7.608 14.703c3.352 3.424 9.126 3.208 12.896-.483 3.77-3.69 4.108-9.459.756-12.883C2.69-2.087-3.083-1.871-6.853 1.82c-3.77 3.69-4.108 9.458-.755 12.883z" fill="#00B95C"/></g>
            <g filter={`url(#${f(5)})`}><path d="M9.932 27.617c1.04 4.482 5.384 7.303 9.7 6.3 4.316-1.002 6.971-5.448 5.93-9.93-1.04-4.483-5.384-7.304-9.7-6.301-4.316 1.002-6.971 5.448-5.93 9.93z" fill="#3186FF"/></g>
            <g filter={`url(#${f(6)})`}><path d="M2.572-8.185C.392-3.329 2.778 2.472 7.9 4.771c5.122 2.3 11.042.227 13.222-4.63 2.18-4.855-.205-10.656-5.327-12.955-5.122-2.3-11.042-.227-13.222 4.63z" fill="#FBBC04"/></g>
            <g filter={`url(#${f(7)})`}><path d="M-3.267 38.686c-5.277-2.072 3.742-19.117 5.984-24.83 2.243-5.712 8.34-8.664 13.616-6.592 5.278 2.071 11.533 13.482 9.29 19.195-2.242 5.713-23.613 14.298-28.89 12.227z" fill="#3186FF"/></g>
            <g filter={`url(#${f(8)})`}><path d="M28.71 17.471c-1.413 1.649-5.1.808-8.236-1.878-3.135-2.687-4.531-6.201-3.118-7.85 1.412-1.649 5.1-.808 8.235 1.878s4.532 6.2 3.119 7.85z" fill="#749BFF"/></g>
            <g filter={`url(#${f(9)})`}><path d="M18.163 9.077c5.81 3.93 12.502 4.19 14.946.577 2.443-3.612-.287-9.727-6.098-13.658-5.81-3.931-12.502-4.19-14.946-.577-2.443 3.612.287 9.727 6.098 13.658z" fill="#FC413D"/></g>
            <g filter={`url(#${f(10)})`}><path d="M-.915 2.684c-1.44 3.473-.97 6.967 1.05 7.804 2.02.837 4.824-1.3 6.264-4.772 1.44-3.473.97-6.967-1.05-7.804-2.02-.837-4.824 1.3-6.264 4.772z" fill="#FFEE48"/></g>
          </g>
          <defs>
            <filter colorInterpolationFilters="sRGB" filterUnits="userSpaceOnUse" height="17.587" id={f(1)} width="19.838" x="-3.288" y="-11.917"><feGaussianBlur stdDeviation="1.117"/></filter>
            <filter colorInterpolationFilters="sRGB" filterUnits="userSpaceOnUse" height="38.565" id={f(2)} width="38.9" x="4.251" y="-13.493"><feGaussianBlur stdDeviation="5.4"/></filter>
            <filter colorInterpolationFilters="sRGB" filterUnits="userSpaceOnUse" height="36.517" id={f(3)} width="40.955" x="-21.889" y="-10.592"><feGaussianBlur stdDeviation="4.591"/></filter>
            <filter colorInterpolationFilters="sRGB" filterUnits="userSpaceOnUse" height="36.595" id={f(4)} width="36.632" x="-19.099" y="-10.278"><feGaussianBlur stdDeviation="4.591"/></filter>
            <filter colorInterpolationFilters="sRGB" filterUnits="userSpaceOnUse" height="34.087" id={f(5)} width="33.533" x=".981" y="8.758"><feGaussianBlur stdDeviation="4.363"/></filter>
            <filter colorInterpolationFilters="sRGB" filterUnits="userSpaceOnUse" height="35.276" id={f(6)} width="35.978" x="-6.143" y="-21.659"><feGaussianBlur stdDeviation="3.954"/></filter>
            <filter colorInterpolationFilters="sRGB" filterUnits="userSpaceOnUse" height="46.523" id={f(7)} width="45.114" x="-11.96" y="-.46"><feGaussianBlur stdDeviation="3.531"/></filter>
            <filter colorInterpolationFilters="sRGB" filterUnits="userSpaceOnUse" height="24.054" id={f(8)} width="25.094" x="10.485" y=".58"><feGaussianBlur stdDeviation="3.159"/></filter>
            <filter colorInterpolationFilters="sRGB" filterUnits="userSpaceOnUse" height="30.007" id={f(9)} width="33.508" x="5.833" y="-12.467"><feGaussianBlur stdDeviation="2.669"/></filter>
            <filter colorInterpolationFilters="sRGB" filterUnits="userSpaceOnUse" height="26.151" id={f(10)} width="22.194" x="-8.355" y="-8.876"><feGaussianBlur stdDeviation="3.303"/></filter>
          </defs>
        </svg>
      );
    }
    case 'claude':
      return (
        <svg {...common} fill="none">
          <path d="M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z" fill="#D97757" fillRule="nonzero"/>
        </svg>
      );
    case 'deepseek':
      return (
        <svg {...common} fill="none">
          <path d="M23.748 4.482c-.254-.124-.364.113-.512.234-.051.039-.094.09-.137.136-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.156-.708-.311-.955-.65-.172-.241-.219-.51-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.093.172.187.129.323-.082.28-.18.552-.266.833-.055.179-.137.217-.329.14a5.526 5.526 0 01-1.736-1.18c-.857-.828-1.631-1.742-2.597-2.458a11.365 11.365 0 00-.689-.471c-.985-.957.13-1.743.388-1.836.27-.098.093-.432-.779-.428-.872.004-1.67.295-2.687.684a3.055 3.055 0 01-.465.137 9.597 9.597 0 00-2.883-.102c-1.885.21-3.39 1.102-4.497 2.623C.082 8.606-.231 10.684.152 12.85c.403 2.284 1.569 4.175 3.36 5.653 1.858 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.133-.284 4.994-1.86.47.234.962.327 1.78.397.63.059 1.236-.03 1.705-.128.735-.156.684-.837.419-.961-2.155-1.004-1.682-.595-2.113-.926 1.096-1.296 2.746-2.642 3.392-7.003.05-.347.007-.565 0-.845-.004-.17.035-.237.23-.256a4.173 4.173 0 001.545-.475c1.396-.763 1.96-2.015 2.093-3.517.02-.23-.004-.467-.247-.588zM11.581 18c-2.089-1.642-3.102-2.183-3.52-2.16-.392.024-.321.471-.235.763.09.288.207.486.371.739.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.167-1.361-.802-2.5-1.86-3.301-3.307-.774-1.393-1.224-2.887-1.298-4.482-.02-.386.093-.522.477-.592a4.696 4.696 0 011.529-.039c2.132.312 3.946 1.265 5.468 2.774.868.86 1.525 1.887 2.202 2.891.72 1.066 1.494 2.082 2.48 2.914.348.292.625.514.891.677-.802.09-2.14.11-3.054-.614zm1-6.44a.306.306 0 01.415-.287.302.302 0 01.2.288.306.306 0 01-.31.307.303.303 0 01-.304-.308zm3.11 1.596c-.2.081-.399.151-.59.16a1.245 1.245 0 01-.798-.254c-.274-.23-.47-.358-.552-.758a1.73 1.73 0 01.016-.588c.07-.327-.008-.537-.239-.727-.187-.156-.426-.199-.688-.199a.559.559 0 01-.254-.078c-.11-.054-.2-.19-.114-.358.028-.054.16-.186.192-.21.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.391.451.462.576.685.914.176.265.336.537.445.848.067.195-.019.354-.25.452z" fill="#4D6BFE"/>
        </svg>
      );
    case 'glm':
      return (
        <svg {...common} fill="none">
          <path d="M11.991 23.503a.24.24 0 00-.244.248.24.24 0 00.244.249.24.24 0 00.245-.249.24.24 0 00-.22-.247l-.025-.001zM9.671 5.365a1.697 1.697 0 011.099 2.132l-.071.172-.016.04-.018.054c-.07.16-.104.32-.104.498-.035.71.47 1.279 1.186 1.314h.366c1.309.053 2.338 1.173 2.286 2.523-.052 1.332-1.152 2.38-2.478 2.327h-.174c-.715.018-1.274.64-1.239 1.368 0 .124.018.23.053.337.209.373.54.658.96.8.75.23 1.517-.125 1.9-.782l.018-.035c.402-.64 1.17-.96 1.92-.711.854.284 1.378 1.226 1.099 2.167a1.661 1.661 0 01-2.077 1.102 1.711 1.711 0 01-.907-.711l-.017-.035c-.2-.323-.463-.58-.851-.711l-.056-.018a1.646 1.646 0 00-1.954.746 1.66 1.66 0 01-1.065.764 1.677 1.677 0 01-1.989-1.279c-.209-.906.332-1.83 1.257-2.043a1.51 1.51 0 01.296-.035h.018c.68-.071 1.151-.622 1.116-1.333a1.307 1.307 0 00-.227-.693 2.515 2.515 0 01-.366-1.403 2.39 2.39 0 01.366-1.208c.14-.195.21-.444.227-.693.018-.71-.506-1.261-1.186-1.332l-.07-.018a1.43 1.43 0 01-.299-.07l-.05-.019a1.7 1.7 0 01-1.047-2.114 1.68 1.68 0 012.094-1.101zm-5.575 10.11c.26-.264.639-.367.994-.27.355.096.633.379.728.74.095.362-.007.748-.267 1.013-.402.41-1.053.41-1.455 0a1.062 1.062 0 010-1.482zm14.845-.294c.359-.09.738.024.992.297.254.274.344.665.237 1.025-.107.36-.396.634-.756.718-.551.128-1.1-.22-1.23-.781a1.05 1.05 0 01.757-1.26zm-.064-4.39c.314.32.49.753.49 1.206 0 .452-.176.886-.49 1.206-.315.32-.74.5-1.185.5-.444 0-.87-.18-1.184-.5a1.727 1.727 0 010-2.412 1.654 1.654 0 012.369 0zm-11.243.163c.364.484.447 1.128.218 1.691a1.665 1.665 0 01-2.188.923c-.855-.36-1.26-1.358-.907-2.228a1.68 1.68 0 011.33-1.038c.593-.08 1.183.169 1.547.652zm11.545-4.221c.368 0 .708.2.892.524.184.324.184.724 0 1.048a1.026 1.026 0 01-.892.524c-.568 0-1.03-.47-1.03-1.048 0-.579.462-1.048 1.03-1.048zm-14.358 0c.368 0 .707.2.891.524.184.324.184.724 0 1.048a1.026 1.026 0 01-.891.524c-.569 0-1.03-.47-1.03-1.048 0-.579.461-1.048 1.03-1.048zm10.031-1.475c.925 0 1.675.764 1.675 1.706s-.75 1.705-1.675 1.705-1.674-.763-1.674-1.705c0-.942.75-1.706 1.674-1.706zm-2.626-.684c.362-.082.653-.356.761-.718a1.062 1.062 0 00-.238-1.028 1.017 1.017 0 00-.996-.294c-.547.14-.881.7-.752 1.257.13.558.675.907 1.225.783zm0 16.876c.359-.087.644-.36.75-.72a1.062 1.062 0 00-.237-1.019 1.018 1.018 0 00-.985-.301 1.037 1.037 0 00-.762.717c-.108.361-.017.754.239 1.028.245.263.606.377.953.305l.043-.01zM17.19 3.5a.631.631 0 00.628-.64c0-.355-.279-.64-.628-.64a.631.631 0 00-.628.64c0 .355.28.64.628.64zm-10.38 0a.631.631 0 00.628-.64c0-.355-.28-.64-.628-.64a.631.631 0 00-.628.64c0 .355.279.64.628.64zm-5.182 7.852a.631.631 0 00-.628.64c0 .354.28.639.628.639a.63.63 0 00.627-.606l.001-.034a.62.62 0 00-.628-.64zm5.182 9.13a.631.631 0 00-.628.64c0 .355.279.64.628.64a.631.631 0 00.628-.64c0-.355-.28-.64-.628-.64zm10.38.018a.631.631 0 00-.628.64c0 .355.28.64.628.64a.631.631 0 00.628-.64c0-.355-.279-.64-.628-.64zm5.182-9.148a.631.631 0 00-.628.64c0 .354.279.639.628.639a.631.631 0 00.628-.64c0-.355-.28-.64-.628-.64zm-.384-4.992a.24.24 0 00.244-.249.24.24 0 00-.244-.249.24.24 0 00-.244.249c0 .142.122.249.244.249zM11.991.497a.24.24 0 00.245-.248A.24.24 0 0011.99 0a.24.24 0 00-.244.249c0 .133.108.236.223.247l.021.001zM2.011 6.36a.24.24 0 00.245-.249.24.24 0 00-.244-.249.24.24 0 00-.244.249.24.24 0 00.244.249zm0 11.263a.24.24 0 00-.243.248.24.24 0 00.244.249.24.24 0 00.244-.249.252.252 0 00-.244-.248zm19.995-.018a.24.24 0 00-.245.248.24.24 0 00.245.25.24.24 0 00.244-.25.252.252 0 00-.244-.248z" fill="#3859FF" fillRule="nonzero"/>
        </svg>
      );
    case 'kimi':
      return (
        <svg {...common} fill="none">
          <path d="M21.846 0a1.923 1.923 0 110 3.846H20.15a.226.226 0 01-.227-.226V1.923C19.923.861 20.784 0 21.846 0z" fill="#1783FF"/>
          <path d="M11.065 11.199l7.257-7.2c.137-.136.06-.41-.116-.41H14.3a.164.164 0 00-.117.051l-7.82 7.756c-.122.12-.302.013-.302-.179V3.82c0-.127-.083-.23-.185-.23H3.186c-.103 0-.186.103-.186.23V19.77c0 .128.083.23.186.23h2.69c.103 0 .186-.102.186-.23v-3.25c0-.069.025-.135.069-.178l2.424-2.406a.158.158 0 01.205-.023l6.484 4.772a7.677 7.677 0 003.453 1.283c.108.012.2-.095.2-.23v-3.06c0-.117-.07-.212-.164-.227a5.028 5.028 0 01-2.027-.807l-5.613-4.064c-.117-.078-.132-.279-.028-.381z" fill="currentColor"/>
        </svg>
      );
    case 'workbuddy': {
      const c = `${uid}-wb-c`;
      const m = `${uid}-wb-m`;
      const g1 = `${uid}-wb-g1`;
      const g2 = `${uid}-wb-g2`;
      const f1 = `${uid}-wb-f1`;
      return (
        <svg {...common} fill="none">
          <g clipPath={`url(#${c})`}>
            <mask height="24" id={m} maskUnits="userSpaceOnUse" style={{maskType: 'luminance'}} width="24" x="0" y="0">
              <path d="M18.821 0H5.179A5.18 5.18 0 0 0 0 5.179v13.642A5.18 5.18 0 0 0 5.179 24h13.642A5.18 5.18 0 0 0 24 18.821V5.179A5.18 5.18 0 0 0 18.821 0" fill="#fff"/>
            </mask>
            <g mask={`url(#${m})`}>
              <path d="M18.821 0H5.179A5.18 5.18 0 0 0 0 5.179v13.642A5.18 5.18 0 0 0 5.179 24h13.642A5.18 5.18 0 0 0 24 18.821V5.179A5.18 5.18 0 0 0 18.821 0" fill={`url(#${g1})`}/>
              <g filter={`url(#${f1})`}><path d="M18.804 33.894a7.722 7.722 0 1 0 0-15.445 7.722 7.722 0 0 0 0 15.445" fill="#ffe355" fillOpacity=".49"/></g>
              <path d="M18.456 2.031c.235-.21.25-.219.422-.23.28-.02.535.115.971.512 1.019.925 2.437 2.827 3.318 4.452l.34.63.482.24c.464.235 1.226.715 1.544.973.144.12.165.122.315.064.675-.263 1.642.086 2.495.904.768.736 1.504 1.994 1.786 3.044.041.17.096.533.116.803.064.95-.24 1.708-.827 2.052-.12.069-.128.088-.125.386.027 1.423-.356 2.842-1.126 4.227-.87 1.555-2.418 3.163-4.513 4.679-1.126.819-3.788 2.37-4.991 2.915-2.884 1.298-5.196 1.795-7.204 1.55-1.197-.146-2.553-.613-3.355-1.156-.211-.146-.245-.155-.406-.109-.859.247-1.983-.26-2.938-1.32-.381-.424-.996-1.465-1.196-2.022-.461-1.303-.37-2.48.245-3.182.159-.181.164-.189.129-.493a12 12 0 0 1-.057-1.71l.02-.445-.666-1.18c-1.033-1.838-1.69-3.381-1.943-4.56-.133-.647-.125-.934.039-1.146.1-.128.428-.261.823-.335.994-.174 3.162-.016 5.575.41l.25.044.551-.488c.914-.81 1.522-1.263 2.642-1.962 1.166-.73 2.483-1.33 3.967-1.806l.475-.152.262-.687c.937-2.473 1.896-4.295 2.58-4.902m-7.845 12.67c-1.059.61-1.588.916-1.977 1.259a5.21 5.21 0 0 0-1.494 5.57c.165.491.47 1.02 1.082 2.08.61 1.058.917 1.587 1.26 1.976a5.21 5.21 0 0 0 5.571 1.493c.491-.165 1.02-.471 2.079-1.082l6.09-3.516c1.058-.611 1.587-.916 1.976-1.259a5.21 5.21 0 0 0 1.492-5.572c-.165-.491-.47-1.02-1.082-2.079-.611-1.058-.916-1.588-1.259-1.976a5.21 5.21 0 0 0-5.571-1.493c-.491.165-1.02.47-2.08 1.082z" fill={`url(#${g2})`}/>
              <path d="M13.882 18.795a1.203 1.203 0 0 0-2.083 1.203l1.295 2.243a1.203 1.203 0 1 0 2.083-1.203zm6.49-3.747a1.203 1.203 0 1 0-2.083 1.203l1.295 2.243a1.203 1.203 0 0 0 2.083-1.203z" fill="#fff"/>
            </g>
          </g>
          <defs>
            <linearGradient gradientUnits="userSpaceOnUse" id={g1} x1="12" x2="12" y1="0" y2="24"><stop stopColor="#0ec8a9"/><stop offset="1" stopColor="#01c886"/></linearGradient>
            <linearGradient gradientUnits="userSpaceOnUse" id={g2} x1="10.098" x2="21.325" y1="6.802" y2="26.248"><stop stopColor="#fff" stopOpacity=".8"/><stop offset=".438" stopColor="#fff"/></linearGradient>
            <clipPath id={c}><path d="M0 0h24v24H0z" fill="#fff"/></clipPath>
            <filter colorInterpolationFilters="sRGB" filterUnits="userSpaceOnUse" height="37.445" id={f1} width="37.446" x=".082" y="7.449"><feGaussianBlur stdDeviation="5.5"/></filter>
          </defs>
        </svg>
      );
    }
  }
}

export function loadCopilotModelPreference(): CopilotModelPreference | null {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(COPILOT_MODEL_STORAGE_KEY) : null;
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || !isBotProviderId(parsed.provider)) return null;
    const model = typeof parsed.model === 'string' && parsed.model.trim() ? parsed.model.trim() : '';
    const effort = normalizeBotEffortLevel(parsed.effort);
    const thinkingEnabled = typeof parsed.thinkingEnabled === 'boolean' ? parsed.thinkingEnabled : false;
    return {provider: parsed.provider, model, effort, thinkingEnabled};
  } catch {
    return null;
  }
}

export function saveCopilotModelPreference(pref: CopilotModelPreference): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(COPILOT_MODEL_STORAGE_KEY, JSON.stringify(pref));
    }
  } catch {
    // Ignore quota / private-mode storage errors.
  }
}

function isAccountReady(account: BotProviderAccountInfo): boolean {
  if (!account.loggedIn || account.paused) return false;
  if (account.cooldownUntil && Date.parse(account.cooldownUntil) > Date.now()) return false;
  return true;
}

export function pickActiveAccount(summary: BotProviderSummary | null | undefined): BotProviderAccountInfo | null {
  if (!summary || !summary.accounts.length) return null;
  return (
    summary.accounts.find(a => a.id === summary.activeAccountId && isAccountReady(a)) ??
    summary.accounts.find(a => a.active && isAccountReady(a)) ??
    summary.accounts.find(isAccountReady) ??
    summary.accounts.find(a => a.id === summary.activeAccountId) ??
    summary.accounts[0] ??
    null
  );
}

export function resolveEffectiveCopilotSelection(
  providers: readonly BotProviderSummary[],
  saved: CopilotModelPreference | null,
): {
  provider: BotProviderId;
  modelCap: BotModelCapability;
  effort: BotEffortLevel | null;
  thinkingEnabled: boolean;
  summary: BotProviderSummary | null;
  activeAccount: BotProviderAccountInfo | null;
} {
  let provider: BotProviderId = saved?.provider ?? 'codex';
  if (!saved) {
    const readyProvider = BOT_PROVIDER_IDS.find(pid => {
      const s = providers.find(p => p.id === pid);
      return Boolean(s?.accounts.some(isAccountReady));
    });
    if (readyProvider) provider = readyProvider;
  }
  const summary = providers.find(p => p.id === provider) ?? null;
  const availableModels = summary?.models?.length ? summary.models : DEFAULT_PROVIDER_MODELS[provider];
  const rawModelId = saved?.provider === provider && saved.model
    ? saved.model
    : summary?.defaultModelId || availableModels[0]?.id || '';
  const modelCap = findProviderModel(provider, rawModelId, availableModels);

  // Default to `low` effort on first load when supported so chat replies stay responsive.
  let effort: BotEffortLevel | null = null;
  if (modelCap.thinkingMode === 'effort') {
    if (saved?.provider === provider && saved.effort) {
      effort = resolveSwitchedEffort(saved.effort, modelCap);
    } else if (modelCap.efforts.some(e => e.value === 'low')) {
      effort = 'low';
    } else {
      effort = modelCap.defaultEffort ?? modelCap.efforts[0]?.value ?? null;
    }
  }
  const thinkingEnabled = modelCap.thinkingMode === 'boolean'
    ? (saved?.provider === provider ? saved.thinkingEnabled : false)
    : false;

  return {
    provider,
    modelCap,
    effort,
    thinkingEnabled,
    summary,
    activeAccount: pickActiveAccount(summary),
  };
}

export function formatModelPillLabel(
  modelCap: BotModelCapability,
  effort: BotEffortLevel | null,
  thinkingEnabled: boolean,
): string {
  const parts = [modelCap.label];
  if (modelCap.thinkingMode === 'effort' && effort) {
    parts.push(EFFORT_LABELS[effort]);
  } else if (modelCap.thinkingMode === 'boolean' && thinkingEnabled) {
    parts.push('深度思考');
  }
  return parts.join(' · ');
}

export function ProviderModelPicker({
  providers,
  provider,
  modelCap,
  effort,
  storedEffort,
  thinkingEnabled,
  storedThinkingEnabled,
  disabled = false,
  align = 'right',
  placement = 'down',
  variant = 'pill',
  defaultEffortMode = 'low',
  closeOnSelect = true,
  showEffortInTrigger = true,
  ariaLabel,
  accountSection,
  onChange,
}: {
  providers: readonly BotProviderSummary[];
  provider: BotProviderId;
  modelCap: BotModelCapability;
  effort: BotEffortLevel | null;
  storedEffort?: BotEffortLevel | null;
  thinkingEnabled: boolean;
  storedThinkingEnabled?: boolean | null;
  disabled?: boolean;
  align?: 'left' | 'right';
  placement?: 'up' | 'down';
  variant?: 'pill' | 'ghost';
  defaultEffortMode?: 'low' | 'model-default';
  closeOnSelect?: boolean;
  showEffortInTrigger?: boolean;
  ariaLabel?: string;
  accountSection?: {
    desktopAvailable: boolean;
    manageHref?: string;
    onSelectAccount?: (provider: BotProviderId, accountId: string) => void;
  };
  onChange: (next: CopilotModelPreference, change: ProviderModelPickerChange) => void;
}) {
  const [open, setOpen] = useState(false);
  const [tabProvider, setTabProvider] = useState<BotProviderId>(provider);
  const [search, setSearch] = useState('');
  const [accountListOpen, setAccountListOpen] = useState(false);
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const desktopSnap = useSyncExternalStore(
    botDesktopClient.subscribe,
    botDesktopClient.getSnapshot,
  );

  usePopoverClamp(open, anchorRef, popoverRef, align);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (anchorRef.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const tabSummary = useMemo(
    () => providers.find(p => p.id === tabProvider) ?? null,
    [providers, tabProvider],
  );
  const tabCliInstall = desktopSnap.cliInstallByProvider[tabProvider] ?? null;
  const tabMeta = PROVIDER_META[tabProvider];
  const showInlineCliInstall = Boolean(
    desktopSnap.bridgePresent &&
    tabSummary &&
    (tabSummary.kind === 'cli' || tabSummary.kind === 'hybrid') &&
    !tabSummary.cliInstalled &&
    tabMeta.cliInstallKind &&
    !tabSummary.accounts.some(a => a.kind === 'api_key' && isAccountReady(a)),
  );
  const tabModels = useMemo(() => {
    const base = tabSummary?.models?.length ? tabSummary.models : DEFAULT_PROVIDER_MODELS[tabProvider];
    const q = search.trim().toLowerCase();
    if (!q) return base;
    return base.filter(m => m.label.toLowerCase().includes(q) || m.id.toLowerCase().includes(q));
  }, [tabSummary, tabProvider, search]);

  const pillLabel = formatModelPillLabel(modelCap, effort, thinkingEnabled);
  const triggerLabel = showEffortInTrigger ? pillLabel : modelCap.label;

  function handleSelectModel(nextProvider: BotProviderId, nextModelId: string) {
    const {preference, change} = resolvePickerModelSelection({
      providers,
      currentProvider: provider,
      nextProvider,
      nextModelId,
      effort,
      storedEffort,
      thinkingEnabled,
      storedThinkingEnabled,
      defaultEffortMode,
    });
    onChange(preference, change);
    if (closeOnSelect) setOpen(false);
  }

  return (
    <div ref={anchorRef} className="vela-mp-anchor">
      <button
        type="button"
        className={`vela-mp-trigger${variant === 'ghost' ? ' is-ghost' : ''}${open ? ' is-active' : ''}`}
        disabled={disabled}
        title={`${PROVIDER_META[provider].name} · ${pillLabel}`}
        aria-label={ariaLabel ?? `选择模型与思考选项：${PROVIDER_META[provider].name} ${pillLabel}`}
        aria-expanded={open}
        onClick={() => {
          setOpen(prev => {
            if (prev) return false;
            setTabProvider(provider);
            setSearch('');
            setAccountListOpen(false);
            return true;
          });
        }}
      >
        <ProviderBrandIcon provider={provider} size={14}/>
        <span className="vela-mp-trigger-label">{triggerLabel}</span>
        <CaretDown size={11} className="vela-mp-caret" aria-hidden="true"/>
      </button>

      {open && (
        <div
          ref={popoverRef}
          className={`vela-mp-popover${align === 'left' ? ' is-left' : ' is-right'}${placement === 'up' ? ' is-up' : ''}`}
          role="dialog"
          aria-label="选择模型与思考选项"
        >
          <div className="vela-mp-tabs" role="tablist" aria-label="AI 提供商">
            {BOT_PROVIDER_IDS.map(pid => {
              const summary = providers.find(p => p.id === pid);
              const ready = Boolean(summary?.accounts.some(isAccountReady));
              return (
                <button
                  key={pid}
                  type="button"
                  role="tab"
                  aria-selected={tabProvider === pid}
                  className={`vela-mp-tab${tabProvider === pid ? ' is-active' : ''}`}
                  onClick={() => {
                    setTabProvider(pid);
                    setSearch('');
                  }}
                >
                  <ProviderBrandIcon provider={pid} size={12}/>
                  <span>{PROVIDER_META[pid].name}</span>
                  {ready && <span className="vela-mp-ready-dot" aria-hidden="true"/>}
                </button>
              );
            })}
          </div>

          <div className="vela-mp-search">
            <MagnifyingGlass size={12} aria-hidden="true"/>
            <input
              type="text"
              value={search}
              placeholder={`搜索 ${PROVIDER_META[tabProvider].name} 模型…`}
              onChange={e => setSearch(e.target.value)}
            />
          </div>

          {showInlineCliInstall && (() => {
            const installing = tabCliInstall?.phase === 'installing' || tabCliInstall?.phase === 'verifying';
            const npmMissing = tabCliInstall?.phase === 'npm_missing';
            const guideUrl = tabCliInstall?.guideUrl || (npmMissing ? 'https://nodejs.org/en/download' : tabMeta.cliGuideUrl);
            return (
              <div className="vela-mp-cli-install" role="status">
                <span className="vela-mp-cli-install-copy">
                  {installing
                    ? (tabCliInstall?.message || `正在安装 ${tabMeta.name} CLI…`)
                    : npmMissing
                      ? '未检测到 Node.js / npm'
                      : tabCliInstall?.phase === 'error'
                        ? tabCliInstall.message
                        : `未检测到本机 ${tabMeta.name} CLI`}
                </span>
                {tabMeta.cliInstallKind === 'npm' && !npmMissing ? (
                  <button
                    type="button"
                    className="vela-mp-cli-install-btn"
                    disabled={installing}
                    onClick={() => void botDesktopClient.installProviderCli(tabProvider)}
                  >
                    {installing ? <SpinnerGap size={12} className="bots-spin" aria-hidden="true"/> : <DownloadSimple size={12} aria-hidden="true"/>}
                    <span>{installing ? '安装中…' : '一键安装'}</span>
                  </button>
                ) : guideUrl ? (
                  <button
                    type="button"
                    className="vela-mp-cli-install-btn"
                    onClick={() => void botDesktopClient.openExternalUrl(guideUrl)}
                  >
                    <ArrowSquareOut size={12} aria-hidden="true"/>
                    <span>{npmMissing ? '下载 Node.js' : '安装指南'}</span>
                  </button>
                ) : null}
              </div>
            );
          })()}

          <div className="vela-mp-list" role="listbox" aria-label="模型列表">
            {tabModels.length === 0 ? (
              <p className="vela-mp-empty">无匹配模型</p>
            ) : (
              tabModels.map(m => {
                const selected = provider === tabProvider && modelCap.id === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className={`vela-mp-option${selected ? ' is-active' : ''}`}
                    onClick={() => handleSelectModel(tabProvider, m.id)}
                  >
                    <span className="vela-mp-option-label">{m.label}</span>
                    {selected && <Check size={13} aria-hidden="true"/>}
                  </button>
                );
              })
            )}
          </div>

          {provider === tabProvider && modelCap.thinkingMode === 'effort' && (
            <div className="vela-mp-footer">
              <span className="vela-mp-opt-label">思考强度</span>
              <div className="vela-mp-effort-pills" role="radiogroup" aria-label="思考强度">
                {modelCap.efforts.map(choice => {
                  const selected = effort === choice.value;
                  return (
                    <button
                      key={choice.value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      className={`vela-mp-effort-pill${selected ? ' is-active' : ''}`}
                      onClick={() =>
                        onChange(
                          {
                            provider,
                            model: modelCap.id,
                            effort: choice.value,
                            thinkingEnabled,
                          },
                          {kind: 'effort', effort: choice.value},
                        )
                      }
                    >
                      {choice.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {provider === tabProvider && modelCap.thinkingMode === 'boolean' && (
            <div className="vela-mp-footer">
              <span className="vela-mp-opt-label">深度思考</span>
              <label className="vela-mp-switch">
                <input
                  type="checkbox"
                  checked={thinkingEnabled}
                  aria-label="深度思考"
                  onChange={e =>
                    onChange(
                      {
                        provider,
                        model: modelCap.id,
                        effort,
                        thinkingEnabled: e.target.checked,
                      },
                      {kind: 'thinking', thinkingEnabled: e.target.checked},
                    )
                  }
                />
                <span className="vela-mp-switch-track" aria-hidden="true"/>
              </label>
            </div>
          )}

          {provider === tabProvider && modelCap.thinkingMode === 'builtin' && (
            <div className="vela-mp-footer">
              <span className="vela-mp-opt-label">内置深度推理</span>
            </div>
          )}

          {accountSection && (() => {
            const tabAccounts = tabSummary?.accounts ?? [];
            const tabActiveAccount = pickActiveAccount(tabSummary);
            const canSwitch = accountSection.desktopAvailable && tabAccounts.length > 1;
            const accountSummaryText = !accountSection.desktopAvailable
              ? `${PROVIDER_META[tabProvider].name} · 仅桌面端可用`
              : tabActiveAccount
                ? `${PROVIDER_META[tabProvider].name} · ${tabActiveAccount.email || tabActiveAccount.label || '系统默认'}`
                : `${PROVIDER_META[tabProvider].name} · 未登录账号`;
            return (
              <div className="vela-mp-account-section">
                <div className="vela-mp-account-row">
                  {canSwitch ? (
                    <button
                      type="button"
                      className="vela-mp-account-inline-btn"
                      aria-expanded={accountListOpen}
                      onClick={() => setAccountListOpen(prev => !prev)}
                      title="切换当前提供商账户"
                    >
                      <UserSwitch size={12} aria-hidden="true"/>
                      <span className="vela-mp-account-label">{accountSummaryText}</span>
                      <CaretDown size={10} className="vela-mp-caret" aria-hidden="true"/>
                    </button>
                  ) : (
                    <span className="vela-mp-account-summary" title={accountSummaryText}>
                      <UserSwitch size={12} aria-hidden="true"/>
                      <span className="vela-mp-account-label">{accountSummaryText}</span>
                    </span>
                  )}
                  {accountSection.manageHref && (
                    <Link
                      className="vela-mp-manage-link"
                      to={accountSection.manageHref}
                      onClick={() => setOpen(false)}
                    >
                      管理账号
                    </Link>
                  )}
                </div>
                {canSwitch && accountListOpen && (
                  <div className="vela-mp-account-sublist" role="menu" aria-label="切换账户">
                    {tabAccounts.map(acc => {
                      const selected = tabActiveAccount?.id === acc.id;
                      const detail = acc.email || acc.maskedKey || (acc.loggedIn ? '已就绪' : '未登录');
                      const title = acc.kind === 'system' ? '系统默认' : (acc.label || detail);
                      return (
                        <button
                          key={acc.id}
                          type="button"
                          role="menuitemradio"
                          aria-checked={selected}
                          className={`vela-mp-option${selected ? ' is-active' : ''}`}
                          onClick={() => {
                            accountSection.onSelectAccount?.(tabProvider, acc.id);
                            setAccountListOpen(false);
                            setOpen(false);
                          }}
                        >
                          <span className="vela-mp-account-copy">
                            <strong>
                              {title}
                              {acc.paused ? '（已暂停）' : !acc.loggedIn ? '（未登录）' : ''}
                            </strong>
                          </span>
                          {selected && <Check size={13} aria-hidden="true"/>}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })()}
        </div>
      )}
    </div>
  );
}

export function ProviderAccountBadge({
  provider,
  summary,
  activeAccount,
  desktopAvailable,
  disabled = false,
  placement = 'down',
  allowEmptyMenu = false,
  manageHref,
  manageLabel = '管理全部 AI 提供商账号 →',
  onSelectAccount,
}: {
  provider: BotProviderId;
  summary: BotProviderSummary | null;
  activeAccount: BotProviderAccountInfo | null;
  desktopAvailable: boolean;
  disabled?: boolean;
  placement?: 'up' | 'down';
  allowEmptyMenu?: boolean;
  manageHref?: string;
  manageLabel?: string;
  onSelectAccount?: (accountId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const accounts = summary?.accounts ?? [];
  const ready = Boolean(activeAccount && isAccountReady(activeAccount));
  const canOpenMenu = allowEmptyMenu || (desktopAvailable && accounts.length > 0);

  usePopoverClamp(open && canOpenMenu, anchorRef, popoverRef, 'right');

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (anchorRef.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const shortAccountLabel = !desktopAvailable
    ? (allowEmptyMenu ? '账户' : '仅桌面端可用')
    : activeAccount
      ? activeAccount.email || activeAccount.label
      : (allowEmptyMenu ? '账户' : '未登录账号');
  const fullLabel = !desktopAvailable && !allowEmptyMenu
    ? '仅桌面端可用'
    : `${PROVIDER_META[provider].name} · ${shortAccountLabel}`;

  return (
    <div ref={anchorRef} className="vela-mp-anchor vela-mp-account-anchor">
      <button
        type="button"
        className={`vela-mp-account-btn${!ready && desktopAvailable ? ' is-warn' : ''}`}
        disabled={disabled || !canOpenMenu}
        aria-expanded={open}
        title={fullLabel}
        onClick={() => setOpen(prev => !prev)}
      >
        <UserSwitch size={12} className="vela-mp-account-icon" aria-hidden="true"/>
        <span className="vela-mp-account-label">
          {(desktopAvailable || allowEmptyMenu) && (
            <span className="vela-mp-account-prov">{PROVIDER_META[provider].name} · </span>
          )}
          {shortAccountLabel}
        </span>
        {canOpenMenu && <CaretDown size={10} className="vela-mp-caret" aria-hidden="true"/>}
      </button>

      {open && canOpenMenu && (
        <div
          ref={popoverRef}
          className={`vela-mp-popover is-right is-narrow${placement === 'up' ? ' is-up' : ''}`}
          role="menu"
          aria-label={`${PROVIDER_META[provider].name} 快速切换账户`}
        >
          <div className="vela-mp-account-head">
            <span>{PROVIDER_META[provider].name} 账户</span>
          </div>
          {accounts.length > 0 ? (
            <div className="vela-mp-list">
              {accounts.map(acc => {
                const selected = activeAccount?.id === acc.id;
                const detail = acc.email || acc.maskedKey || (acc.loggedIn ? '已就绪' : '未登录');
                const title = acc.kind === 'system' ? '系统默认' : (acc.label || detail);
                return (
                  <button
                    key={acc.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={selected}
                    disabled={!desktopAvailable}
                    className={`vela-mp-option${selected ? ' is-active' : ''}`}
                    onClick={() => {
                      setOpen(false);
                      onSelectAccount?.(acc.id);
                    }}
                  >
                    <span className="vela-mp-account-copy">
                      <strong>
                        {title}
                        {acc.paused ? '（已暂停）' : !acc.loggedIn ? '（未登录）' : ''}
                      </strong>
                      {detail !== title && <span>{detail}</span>}
                    </span>
                    {selected && <Check size={13} aria-hidden="true"/>}
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="vela-mp-empty">
              {desktopAvailable
                ? `尚未添加 ${PROVIDER_META[provider].name} 账户`
                : '请在电脑桌面端切换或登录账户'}
            </p>
          )}
          {manageHref && (
            <div className="vela-mp-account-foot">
              <Link
                className="vela-mp-manage-link"
                to={manageHref}
                onClick={() => setOpen(false)}
              >
                {manageLabel}
              </Link>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
