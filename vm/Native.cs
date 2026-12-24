#if AOT
using System;
using System.Linq;
using System.Collections.Generic;
using L = System.Collections.Generic.List<object>;
using D = System.Collections.Generic.Dictionary<string, object>;

partial class VM
{
    static T Located<T>(T value,ref string at,string loc){at=loc;return value;}
    static long Number(long n)
    {
        return n;
    }

    static long LengthNative(object x)
    {
        return x is string ? Chars((string)x).Length : x is L ? ((L)x).Count : ((D)x).Count;
    }

    static object FetchNative(object x, string key, object fallback)
    {
        object v;
        return ((D)x).TryGetValue(key, out v) ? v : fallback;
    }

    static object CopyValue(object v)
    {
        if (v is L)
            return new L((L)v);
        if (v is D && !(v is Rec))
            return new D((D)v);
        return v;
    }

    static object Mutate(string k, object v, object key, object value)
    {
        if (v is L)
            tries.Remove((L)v);
        if (k == "追加")
            ((L)v).Add(key);
        else if (k == "置")
            ((L)v)[Index(key, ((L)v).Count)] = value;
        else
            ((D)v)[(string)key] = value;
        return null;
    }

    static object IndexNative(object v, long i)
    {
        if (v is string)
        {
            var a = Chars((string)v);
            return a[Index(i, a.Length)];
        }

        var l = (L)v;
        return l[Index(i, l.Count)];
    }

    static IEnumerable<object> Sequence(object v)
    {
        return v is string ? (IEnumerable<object>)Chars((string)v) : (L)v;
    }

    static IEnumerable<object> NativeRange(object start, object end)
    {
        long stop = (long)Raw(end);
        for (long j = (long)Raw(start); j < stop; j++)
            yield return start is Unit ? With(j, ((Unit)start).U) : j;
    }
#if !NATIVEUI
 object UI(string k,object[] v){if(k=="面板"||k=="控件")return v;throw new Exception("需要窗口支持");}
#endif
}
#endif

